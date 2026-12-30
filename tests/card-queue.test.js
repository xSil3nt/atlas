import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ORIGIN, callRoute, seedAccount } from './api-helper.js';
import { createMemoryD1 } from './d1-helper.js';
import { cardEditorRoute } from '../worker/card-editor.js';

const metadata = JSON.parse(readFileSync(new URL('./fixtures/cards-metadata.json', import.meta.url)));
const baseSha = '1'.repeat(40);
const draft = i => ({ action: 'save', baseSha, original: metadata.cards[i], card: { ...metadata.cards[i], artist: 'Updated' } });
async function setup() {
  const { sql, DB } = createMemoryD1();
  const env = { DB, APP_ORIGIN: ORIGIN, GITHUB_APP_ID: '123', GITHUB_INSTALLATION_ID: '456' };
  async function client(key) {
    const auth = await seedAccount(sql, { id: key.repeat(64), name: 'Admin' + key, role: 'admin', discordId: key.repeat(18), tokenChar: key });
    return async (body, suffix = '') => {
      const res = await callRoute(cardEditorRoute, env, '/api/admin/cards/queue' + suffix, { auth, body, method: body ? 'POST' : 'GET' });
      if (suffix) return res;
      return res.json();
    };
  }
  return { sql, env, send: await client('1'), other: await client('2') };
}

test('private drafts survive reload, coalesce, protect stale edits and undo without GitHub', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network'));
  const { send, other } = await setup();
  const art = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF1sAAAAASUVORK5CYII=';
  const write = { ...draft(0), art, revision: crypto.randomUUID() };
  const first = (await send(write)).drafts[0];
  assert.equal(first.version, write.revision);
  assert.deepEqual((await send(write)).drafts, [first]);
  assert.equal((await other()).drafts.length, 0);
  assert.ok((await other()).busy.length);
  assert.equal((await other(undefined, '?art=' + first.version)).status, 404);
  const edit = draft(0);
  edit.card.artist = 'Revised';
  const updated = await send({ ...edit, version: first.version });
  assert.equal(updated.drafts.length, 1);
  assert.equal(updated.drafts[0].id, first.id);
  assert.equal((await send()).drafts[0].card.artist, 'Revised');
  assert.equal((await send(undefined, '?art=' + updated.drafts[0].version)).status, 200);
  assert.ok((await send({ action: 'undo', version: first.version })).error);
  assert.equal((await send({ action: 'undo', version: updated.drafts[0].version })).drafts.length, 0);
});

test('manual publish chains commits, resumes interrupted ref update and keeps later saves', async t => {
  const { env, send, sql } = await setup();
  env.GITHUB_APP_PRIVATE_KEY = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' } }).privateKey;
  let head = baseSha, patches = 0, catalog;
  const commits = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const path = String(url);
    if (path.endsWith('/access_tokens')) return Response.json({ token: 'install-token' });
    if (path.includes('/git/ref/heads/')) return Response.json({ object: { sha: head } });
    if (path.includes('/contents/metadata.json')) return Response.json({ encoding: 'base64', content: Buffer.from(JSON.stringify(metadata)).toString('base64') });
    if (path.includes('/git/trees/')) return Response.json({ tree: [...metadata.cards.map(c => c.path), 'mainback.png', 'resback.png'].map(path => ({ path, type: 'blob', size: 128 })) });
    if (path.includes('/git/commits/')) return Response.json({ tree: { sha: baseSha } });
    if (path.endsWith('/git/trees')) {
      catalog = JSON.parse(JSON.parse(init.body).tree[0].content);
      return Response.json({ sha: baseSha });
    }
    if (path.endsWith('/git/commits')) {
      commits.push(JSON.parse(init.body));
      return Response.json({ sha: String(commits.length + 1).repeat(40) });
    }
    if (init.method === 'PATCH') {
      patches++;
      head = JSON.parse(init.body).sha;
      throw new Error('Simulated lost response');
    }
    if (path.endsWith('/metadata.json')) return Response.json(catalog);
    throw new Error(path);
  });
  const stale = draft(0);
  stale.original = { ...stale.original, artist: 'Older artist' };
  const [outdated] = (await send(stale)).drafts;
  const frozen = await send({ action: 'start', versions: [outdated.version] });
  assert.match((await send({ action: 'step', id: frozen.id })).error, /changed on GitHub/);
  assert.equal(commits.length, 0);
  const cancelled = await send({ action: 'cancel', id: frozen.id });
  assert.equal(cancelled.batch, null);
  assert.equal(cancelled.drafts.length, 1);
  await send({ action: 'undo', version: outdated.version });
  await send(draft(0));
  const { drafts } = await send(draft(1));
  const { id } = await send({ action: 'start', versions: drafts.map(d => d.version) });
  assert.ok(id);
  assert.ok((await send({ action: 'undo', version: drafts[0].version })).error);
  const step = () => send({ action: 'step', id });
  assert.equal((await step()).done, 1);
  await send(draft(2));
  assert.equal((await send()).batch.done, 1);
  assert.equal((await step()).done, 2);
  assert.equal(patches, 0);
  assert.ok((await step()).error);
  assert.equal((await step()).published, true);
  assert.equal(patches, 1);
  assert.deepEqual(commits.map(c => c.parents[0]), [baseSha, '2'.repeat(40)]);
  assert.equal(commits[0].author.name, 'Admin1');
  assert.equal(catalog.cards[0].artist, 'Updated');
  assert.equal(catalog.cards[1].artist, 'Updated');
  assert.equal((await send()).drafts.length, 1);
  assert.equal(sql.prepare('SELECT count(*) n FROM audit').get().n, 2);
});
