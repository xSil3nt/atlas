import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { digest } from '../worker/auth.js';
import { decksRoute } from '../worker/decks.js';

const origin = 'https://atlas.shazin.dev';
const userId = 'a'.repeat(64);
const token = 'b'.repeat(64);
const csrf = await digest('atlas-csrf:' + token);

async function fixture() {
  const sql = new DatabaseSync(':memory:');
  for (const file of ['0001_catalog.sql', '0002_accounts.sql', '0003_decks.sql']) {
    sql.exec(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
  }
  sql.prepare("INSERT INTO users(id, discord_id, display_name) VALUES (?, '111111111111111111', 'Player')").run(userId);
  sql.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES (?,?,unixepoch()+3600)').run(await digest(token), userId);
  function prepare(query, values = []) {
    return { bind: (...args) => prepare(query, args),
      first: async () => sql.prepare(query).get(...values) ?? null,
      all: async () => ({ results: sql.prepare(query).all(...values) }),
      run: async () => ({ meta: sql.prepare(query).run(...values) }) };
  }
  const DB = { prepare, batch: async statements => {
    sql.exec('BEGIN');
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      sql.exec('COMMIT');
      return results;
    } catch (error) { sql.exec('ROLLBACK'); throw error; }
  } };
  return { sql, env: { DB, APP_ORIGIN: origin } };
}

function request(path, { method = 'GET', body, signed = true } = {}) {
  const headers = {};
  if (signed) Object.assign(headers, { Cookie: `__Host-atlas-session=${token}`, Origin: origin, 'X-Atlas-CSRF': csrf });
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return new Request(origin + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function call(env, path, options) {
  const req = request(path, options);
  try { return await decksRoute(req, env, new URL(req.url)); }
  catch (error) { return Response.json({ error: error.message }, { status: error.status || 500 }); }
}

const firstDeck = { mode: 'normal', name: 'Repeated IDs', description: 'A test deck', notes: 'Private note',
  visibility: 'private', contents: { main: { 'cards/a.png': 3 }, resource: { 'resources/a.png': 1 } },
  casualPool: { 'cards/a.png': 3 }, catalogSha: '1'.repeat(40) };

test('owner deck creation, imports, revisions and checkpoints are idempotent', async () => {
  const { env, sql } = await fixture();
  const body = { ...firstDeck, operationKey: 'import:first', importKey: 'guest-deck-1' };
  const created = await call(env, '/api/decks', { method: 'POST', body });
  assert.equal(created.status, 200);
  const deck = (await created.json()).deck;
  assert.equal(deck.revision, 1);
  assert.equal(deck.contents.main['cards/a.png'], 3);
  assert.equal(deck.notes, 'Private note');
  const retry = await call(env, '/api/decks', { method: 'POST', body });
  assert.equal((await retry.json()).duplicate, true);
  const retryOtherKey = await call(env, '/api/decks', { method: 'POST', body: { ...body, operationKey: 'import:second' } });
  assert.equal((await retryOtherKey.json()).duplicate, true);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM decks').get().n, 1);

  const patch = { expectedRevision: 1, operationKey: 'save:1', name: 'Updated', notes: 'Still private' };
  const saved = await call(env, `/api/decks/${deck.id}`, { method: 'PATCH', body: patch });
  assert.equal((await saved.json()).deck.revision, 2);
  const replay = await call(env, `/api/decks/${deck.id}`, { method: 'PATCH', body: patch });
  assert.equal((await replay.json()).duplicate, true);
  const stale = await call(env, `/api/decks/${deck.id}`, { method: 'PATCH', body: { ...patch, operationKey: 'save:stale', name: 'Lost' } });
  assert.equal(stale.status, 409);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM deck_versions').get().n, 2);
});

test('shared links omit private fields, remain stable and stop resolving when revoked', async () => {
  const { env } = await fixture();
  const deck = (await (await call(env, '/api/decks', { method: 'POST', body: { ...firstDeck, operationKey: 'create:share' } })).json()).deck;
  const shared = await call(env, `/api/decks/${deck.id}/share`, { method: 'POST', body: {
    expectedRevision: 1, operationKey: 'share:on', visibility: 'unlisted' } });
  const publicDeck = (await shared.json()).deck;
  const tokenValue = publicDeck.shareToken;
  const link = await call(env, `/api/shared-decks/${tokenValue}`, { signed: false });
  const payload = (await link.json()).deck;
  assert.equal(payload.name, 'Repeated IDs');
  assert.equal('notes' in payload, false);
  assert.equal('casualPool' in payload, false);
  const revoked = await call(env, `/api/decks/${deck.id}/share`, { method: 'POST', body: {
    expectedRevision: 2, operationKey: 'share:off', revoke: true, visibility: 'private' } });
  assert.equal((await revoked.json()).deck.shareToken, null);
  assert.equal((await call(env, `/api/shared-decks/${tokenValue}`, { signed: false })).status, 404);
});

test('version restore creates a new checkpoint and archived decks stay owner-only', async () => {
  const { env, sql } = await fixture();
  const deck = (await (await call(env, '/api/decks', { method: 'POST', body: { ...firstDeck, operationKey: 'create:versions' } })).json()).deck;
  await call(env, `/api/decks/${deck.id}`, { method: 'PATCH', body: { expectedRevision: 1, operationKey: 'rename', name: 'Changed' } });
  const restored = await call(env, `/api/decks/${deck.id}/restore`, { method: 'POST', body: {
    revision: 1, expectedRevision: 2, operationKey: 'restore:one' } });
  assert.equal((await restored.json()).deck.name, 'Repeated IDs');
  assert.equal(sql.prepare('SELECT revision FROM decks').get().revision, 3);
  await call(env, `/api/decks/${deck.id}`, { method: 'PATCH', body: {
    expectedRevision: 3, operationKey: 'archive:one', archivedAt: Math.floor(Date.now() / 1000) } });
  const normalList = await call(env, '/api/decks');
  assert.equal((await normalList.json()).decks.length, 0);
  const fullList = await call(env, '/api/decks?includeArchived=1');
  assert.equal((await fullList.json()).decks.length, 1);
});

test('unauthenticated owners cannot read cloud decks and malformed sections are rejected', async () => {
  const { env } = await fixture();
  assert.equal((await call(env, '/api/decks', { signed: false })).status, 401);
  const result = await call(env, '/api/decks', { method: 'POST', body: { ...firstDeck,
    contents: { main: [['cards/a.png', 1], ['cards/a.png', 2]] }, operationKey: 'invalid' } });
  assert.equal(result.status, 400);
});

test('account erasure removes owner decks and their checkpoint data', async () => {
  const { env, sql } = await fixture();
  await call(env, '/api/decks', { method: 'POST', body: { ...firstDeck, operationKey: 'create:erase', importKey: 'guest:erase' } });
  sql.prepare("UPDATE users SET discord_id=NULL, display_name='Deleted player', status='deleted' WHERE id=?").run(userId);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM decks').get().n, 0);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM deck_versions').get().n, 0);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM deck_imports').get().n, 0);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM deck_operations').get().n, 0);
});
