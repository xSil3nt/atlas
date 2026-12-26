import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ORIGIN, callRoute, seedAccount } from './api-helper.js';
import { createMemoryD1 } from './d1-helper.js';
import { decksRoute, serveDeckPreviewImage } from '../worker/decks.js';

const userId = 'a'.repeat(64);

async function fixture() {
  const { sql, DB } = createMemoryD1(['0001_catalog.sql', '0002_accounts.sql', '0003_decks.sql', '0007_deck_previews.sql', '0008_preview_format.sql', '0011_user_themes.sql'], { foreignKeys: true });
  const auth = await seedAccount(sql, { id: userId, discordId: '111111111111111111', name: 'Player', tokenChar: 'b' });
  const env = { DB, APP_ORIGIN: ORIGIN };
  const call = (path, { signed = true, ...options } = {}) => callRoute(decksRoute, env, path, {
    ...options,
    auth: signed ? auth : null,
  });
  return { sql, env, call };
}

const firstDeck = { mode: 'normal', name: 'Crimson List', description: 'A test deck',
  contents: { main: { 'cards/a.png': 3 }, resource: { 'resources/a.png': 1 } },
  casualPool: { 'cards/a.png': 3 }, catalogSha: '1'.repeat(40) };

test('owner deck creation, imports, revisions and checkpoints are idempotent', async () => {
  const { call, sql } = await fixture();
  const body = { ...firstDeck, operationKey: 'import:first', importKey: 'guest-deck-1' };
  const created = await call( '/api/decks', { method: 'POST', body });
  assert.equal(created.status, 200);
  const deck = (await created.json()).deck;
  assert.equal(deck.revision, 1);
  assert.match(deck.shareToken, /^[a-f0-9]{64}$/);
  assert.equal('catalogSha' in deck, false);
  assert.equal('visibility' in deck, false);
  assert.equal('notes' in deck, false);
  assert.equal(deck.contents.main['cards/a.png'], 3);
  assert.equal(deck.description, 'A test deck');
  const retry = await call( '/api/decks', { method: 'POST', body });
  assert.equal((await retry.json()).duplicate, true);
  const retryOtherKey = await call( '/api/decks', { method: 'POST', body: { ...body, operationKey: 'import:second' } });
  assert.equal((await retryOtherKey.json()).duplicate, true);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM decks').get().n, 1);

  const patch = { expectedRevision: 1, operationKey: 'save:1', name: 'Updated', description: 'Updated desc' };
  const saved = await call( `/api/decks/${deck.id}`, { method: 'PATCH', body: patch });
  const savedDeck = (await saved.json()).deck;
  assert.equal(savedDeck.revision, 2);
  assert.equal(savedDeck.description, 'Updated desc');
  const replay = await call( `/api/decks/${deck.id}`, { method: 'PATCH', body: patch });
  assert.equal((await replay.json()).duplicate, true);
  const stale = await call( `/api/decks/${deck.id}`, { method: 'PATCH', body: { ...patch, operationKey: 'save:stale', name: 'Lost' } });
  assert.equal(stale.status, 409);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM deck_versions').get().n, 2);
});

test('every saved deck has a share link with description and author, omits casualPool, and stops resolving on delete', async () => {
  const { call, sql } = await fixture();
  const deck = (await (await call( '/api/decks', { method: 'POST', body: { ...firstDeck, operationKey: 'create:share' } })).json()).deck;
  assert.match(deck.shareToken, /^[a-f0-9]{64}$/);
  const link = await call( `/api/shared-decks/${deck.shareToken}`, { signed: false });
  assert.equal(link.status, 200);
  const payload = (await link.json()).deck;
  assert.equal(payload.name, 'Crimson List');
  assert.equal(payload.description, 'A test deck');
  assert.equal(payload.author, 'Player');
  assert.equal('casualPool' in payload, false);

  const legacyShareEndpoint = await call( `/api/decks/${deck.id}/share`, { method: 'POST', body: {
    expectedRevision: 1, operationKey: 'share:legacy', visibility: 'unlisted' } });
  assert.equal(legacyShareEndpoint.status, 404);

  const deleted = await call( `/api/decks/${deck.id}`, { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), { deleted: true });
  assert.equal(sql.prepare('SELECT count(*) AS n FROM decks').get().n, 0);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM deck_versions').get().n, 0);
  assert.equal((await call( `/api/shared-decks/${deck.shareToken}`, { signed: false })).status, 404);
});

test('version restore creates a new checkpoint preserving name and description', async () => {
  const { call, sql } = await fixture();
  const deck = (await (await call( '/api/decks', { method: 'POST', body: { ...firstDeck, operationKey: 'create:versions' } })).json()).deck;
  await call( `/api/decks/${deck.id}`, { method: 'PATCH', body: {
    expectedRevision: 1, operationKey: 'rename', name: 'Changed', description: 'Edited desc' } });
  const restored = await call( `/api/decks/${deck.id}/restore`, { method: 'POST', body: {
    revision: 1, expectedRevision: 2, operationKey: 'restore:one' } });
  const restoredDeck = (await restored.json()).deck;
  assert.equal(restoredDeck.name, 'Crimson List');
  assert.equal(restoredDeck.description, 'A test deck');
  assert.equal(sql.prepare('SELECT revision FROM decks').get().revision, 3);
  const list = await call( '/api/decks');
  assert.equal((await list.json()).decks.length, 1);
});

test('unauthenticated owners cannot read cloud decks and malformed sections are rejected', async () => {
  const { call } = await fixture();
  assert.equal((await call( '/api/decks', { signed: false })).status, 401);
  const result = await call( '/api/decks', { method: 'POST', body: { ...firstDeck,
    contents: { main: [['cards/a.png', 1], ['cards/a.png', 2]] }, operationKey: 'invalid' } });
  assert.equal(result.status, 400);
});

test('account erasure removes owner decks and their checkpoint data', async () => {
  const { call, sql } = await fixture();
  await call( '/api/decks', { method: 'POST', body: { ...firstDeck, operationKey: 'create:erase', importKey: 'guest:erase' } });
  sql.prepare("UPDATE users SET discord_id=NULL, display_name='Deleted player', status='deleted' WHERE id=?").run(userId);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM decks').get().n, 0);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM deck_versions').get().n, 0);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM deck_imports').get().n, 0);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM deck_operations').get().n, 0);
});

const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);

test('deck preview uploads validate image type, signatures, size, and revision, and serve with edge cache headers', async () => {
  const { call, env, sql } = await fixture();
  const created = await (await call('/api/decks', { method: 'POST', body: { ...firstDeck, operationKey: 'create:preview' } })).json();
  const deck = created.deck;

  assert.equal((await call(`/api/decks/${deck.id}/preview`, {
    method: 'PUT', signed: false, headers: { 'Content-Type': 'image/jpeg' }, body: jpegBytes,
  })).status, 401);

  assert.equal((await call(`/api/decks/${deck.id}/preview`, {
    method: 'PUT', headers: { 'Content-Type': 'image/webp' }, body: jpegBytes,
  })).status, 415);

  assert.equal((await call(`/api/decks/${deck.id}/preview`, {
    method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: new Uint8Array([1, 2, 3, 4]),
  })).status, 415);

  assert.equal((await call(`/api/decks/${deck.id}/preview`, {
    method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: new Uint8Array(350_001),
  })).status, 413);

  assert.equal((await call(`/api/decks/${deck.id}/preview`, {
    method: 'PUT',
    headers: { 'Content-Type': 'image/jpeg', 'X-Atlas-Deck-Revision': '99' },
    body: jpegBytes,
  })).status, 400);

  const uploaded = await call(`/api/decks/${deck.id}/preview`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'image/jpeg',
      'X-Atlas-Deck-Revision': '1',
      'X-Atlas-Theme-Color': '#DC2626',
    },
    body: jpegBytes,
  });
  assert.equal(uploaded.status, 200);
  assert.deepEqual(await uploaded.json(), { previewRevision: 1, previewFormat: 1, themeColor: '#dc2626' });

  const patched = await call(`/api/decks/${deck.id}`, {
    method: 'PATCH',
    body: { expectedRevision: 1, operationKey: 'bump:rev2', name: 'Crimson List v2' },
  });
  assert.equal(patched.status, 200);

  const stale = await call(`/api/decks/${deck.id}/preview`, {
    method: 'PUT',
    headers: { 'Content-Type': 'image/png', 'X-Atlas-Deck-Revision': '1' },
    body: pngBytes,
  });
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { stale: true, currentRevision: 2 });

  const uploadedV2 = await call(`/api/decks/${deck.id}/preview`, {
    method: 'PUT',
    headers: { 'Content-Type': 'image/png', 'X-Atlas-Deck-Revision': '2', 'X-Atlas-Preview-Format': '2' },
    body: pngBytes,
  });
  assert.equal(uploadedV2.status, 200);

  const list = await (await call('/api/decks')).json();
  assert.equal(list.decks[0].previewRevision, 2);
  assert.equal(list.decks[0].previewFormat, 2);
  assert.equal('image' in list.decks[0], false);

  const shared = (await (await call(`/api/shared-decks/${deck.shareToken}`, { signed: false })).json()).deck;
  assert.equal(shared.previewRevision, 2);
  assert.equal(shared.previewType, 'image/png');
  assert.equal(shared.shareToken, deck.shareToken);
  assert.equal('image' in shared, false);

  const versionTag = `${shared.previewRevision}-${shared.previewUpdatedAt}`;
  const getImmutable = await serveDeckPreviewImage(
    new Request(`${ORIGIN}/og/share/${deck.shareToken}.png?v=${versionTag}`),
    env,
    null,
    deck.shareToken,
  );
  assert.equal(getImmutable.status, 200);
  assert.equal(getImmutable.headers.get('Content-Type'), 'image/png');
  assert.equal(getImmutable.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  assert.deepEqual(new Uint8Array(await getImmutable.arrayBuffer()), pngBytes);

  const getUnversioned = await serveDeckPreviewImage(
    new Request(`${ORIGIN}/og/share/${deck.shareToken}.png`),
    env,
    null,
    deck.shareToken,
  );
  assert.equal(getUnversioned.headers.get('Cache-Control'), 'public, max-age=300');

  const headRes = await serveDeckPreviewImage(
    new Request(`${ORIGIN}/og/share/${deck.shareToken}.png`, { method: 'HEAD' }),
    env,
    null,
    deck.shareToken,
  );
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('Content-Length'), String(pngBytes.byteLength));
  assert.equal((await headRes.arrayBuffer()).byteLength, 0);

  // D1 in production returns BLOB columns as JS arrays of numbers instead of Uint8Array.
  const arrayBlobEnv = {
    DB: {
      prepare: () => ({
        bind: () => ({
          first: async () => ({
            image: Array.from(jpegBytes),
            content_type: 'image/jpeg',
            revision: 2,
            updated_at: shared.previewUpdatedAt,
          }),
        }),
      }),
    },
  };
  const d1BlobRes = await serveDeckPreviewImage(
    new Request(`${ORIGIN}/og/share/${deck.shareToken}.jpg?v=${versionTag}`),
    arrayBlobEnv,
    null,
    deck.shareToken,
  );
  assert.equal(d1BlobRes.status, 200);
  assert.deepEqual(new Uint8Array(await d1BlobRes.arrayBuffer()), jpegBytes);

  await call(`/api/decks/${deck.id}`, { method: 'DELETE' });
  assert.equal(sql.prepare('SELECT count(*) AS n FROM deck_previews').get().n, 0);
  const afterDelete = await serveDeckPreviewImage(
    new Request(`${ORIGIN}/og/share/${deck.shareToken}.png`),
    env,
    null,
    deck.shareToken,
  );
  assert.equal(afterDelete.status, 404);
});
