import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ORIGIN, callRoute, seedAccount } from './api-helper.js';
import { createMemoryD1 } from './d1-helper.js';
import { decksRoute } from '../worker/decks.js';

const userId = 'a'.repeat(64);

async function fixture() {
  const { sql, DB } = createMemoryD1(['0001_catalog.sql', '0002_accounts.sql', '0003_decks.sql'], { foreignKeys: true });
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
