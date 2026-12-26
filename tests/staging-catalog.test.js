import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryD1 } from './d1-helper.js';
import { buildCardCatalog } from '../shared/catalog.js';
import { bundledCardUrl, FALLBACK_SHA } from '../shared/cards-source.js';
import { syncCatalog } from '../worker/catalog.js';
import worker from '../worker/index.js';

const origin = 'https://atlas-v2-sandbox.atlas-fixture.workers.dev';

test('staging mode starts from the bundled catalog without contacting GitHub', async () => {
  const { DB } = createMemoryD1();
  const raw = JSON.parse(readFileSync(new URL('./fixtures/cards-metadata.json', import.meta.url), 'utf8'));
  const catalog = buildCardCatalog(raw, bundledCardUrl);
  const env = {
    APP_ORIGIN: origin,
    ATLAS_REHEARSAL: '1',
    DB,
    ASSETS: { fetch: request => {
      assert.equal(new URL(request.url).pathname, '/catalog-fallback.json');
      return Response.json({ ...catalog, stale: true, sha: FALLBACK_SHA });
    } },
  };
  const result = await syncCatalog(env, { request: () => assert.fail('Staging mode contacted GitHub') });
  assert.equal(result.sha, FALLBACK_SHA);
  assert.equal(JSON.parse(result.catalog).stale, undefined);
  const pinned = JSON.parse(result.catalog);
  assert.equal(pinned.backs.main, '/catalog-art/mainback.png');
  assert.equal((await worker.fetch(new Request(origin + '/api/cards/' + FALLBACK_SHA), env)).status, 404);
  const url = origin + '/api/cards';
  const fresh = await worker.fetch(new Request(url), env);
  const tag = fresh.headers.get('ETag');
  assert.equal(fresh.status, 200);
  for (const condition of [tag, `W/${tag}`, `"old-revision", W/${tag}`, '*']) {
    const matched = await worker.fetch(new Request(url, { headers: { 'If-None-Match': condition } }), env);
    assert.equal(matched.status, 304);
  }
  const missed = await worker.fetch(new Request(url, { headers: { 'If-None-Match': 'W/"old-revision"' } }), env);
  assert.equal(missed.status, 200);
  assert.equal((await worker.fetch(new Request(origin + '/api/admin/cards'), env)).status, 503);
});

test('staging mode cannot run at the production origin', async () => {
  const APP_ORIGIN = 'https://atlas.shazin.dev';
  const result = await worker.fetch(new Request(APP_ORIGIN + '/api/cards'), { APP_ORIGIN, ATLAS_REHEARSAL: '1' });
  assert.equal(result.status, 503);
});

test('rehearsal mode guards production cards repo and production mode syncs live catalog', async () => {
  const { DB, sql } = createMemoryD1();
  const raw = JSON.parse(readFileSync(new URL('./fixtures/cards-metadata.json', import.meta.url), 'utf8'));
  const liveSha = 'f'.repeat(40);
  const rehearsalEnv = {
    APP_ORIGIN: origin,
    ATLAS_REHEARSAL: '1',
    ATLAS_LIVE_CARD_EDITOR: '1',
    DB,
  };
  const blockedResponse = await worker.fetch(new Request(origin + '/api/admin/cards'), rehearsalEnv);
  assert.equal(blockedResponse.status, 503);

  const prodOrigin = 'https://atlas.shazin.dev';
  const prodEnv = { APP_ORIGIN: prodOrigin, DB };
  const editorResponse = await worker.fetch(new Request(prodOrigin + '/api/admin/cards'), prodEnv);
  assert.equal(editorResponse.status, 401);

  const expectedPaths = [...new Set([...raw.cards.map(card => card.path), 'mainback.png', 'resback.png'])];
  const oldSha = 'a'.repeat(40);
  sql.prepare('INSERT INTO current_catalog(singleton,sha,checked_at,catalog) VALUES (1, ?, 0, ?)').run(oldSha, '{}');
  sql.prepare("INSERT INTO share_previews(id, content_type, theme_color, image) VALUES (?, 'image/jpeg', '#ffffff', ?)")
    .run('1'.repeat(24), new Uint8Array([1]));
  const synced = await syncCatalog(prodEnv, {
    request: async url => {
      if (String(url).includes('/git/ref/heads/')) return Response.json({ object: { sha: liveSha } });
      if (String(url).endsWith('/metadata.json')) return Response.json(raw);
      if (String(url).includes('/git/trees/')) {
        return Response.json({ truncated: false, tree: expectedPaths.map(path => ({ path, type: 'blob', size: 128 })) });
      }
      throw new Error('Unexpected fetch in test: ' + url);
    },
  });
  assert.equal(synced.sha, liveSha);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM share_previews').get().n, 0);
  assert.deepEqual(sql.prepare('SELECT sha FROM current_catalog').all().map(row => row.sha), [liveSha]);
  const pinned = JSON.parse(synced.catalog);
  assert.ok(pinned.resources[0].url.includes(`/${liveSha}/`));
});

test('a stale catalog cannot confirm a share or export during a failed refresh', async () => {
  const { sql, DB } = createMemoryD1();
  const APP_ORIGIN = 'https://atlas.shazin.dev';
  const sha = 'b'.repeat(40);
  sql.prepare("INSERT INTO current_catalog VALUES (1, ?, 0, '{}')").run(sha);
  sql.exec('INSERT INTO catalog_sync VALUES (1, unixepoch() + 30)');
  const request = new Request(APP_ORIGIN + '/api/cards?current=1', { headers: { 'If-None-Match': `"${sha}"` } });
  const response = await worker.fetch(request, { APP_ORIGIN, DB });
  assert.equal(response.status, 503);
});
