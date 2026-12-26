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
  const { DB } = createMemoryD1(['0001_catalog.sql']);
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
  assert.equal(result.art_verified, 1);
  assert.equal(JSON.parse(result.catalog).stale, undefined);
  const pinned = JSON.parse(result.catalog);
  assert.equal(pinned.backs.main, '/catalog-art/mainback.png');
  assert.equal((await worker.fetch(new Request(origin + '/api/cards/' + FALLBACK_SHA), env)).status, 404);
  for (const path of ['/api/cards']) {
    const url = origin + path;
    const fresh = await worker.fetch(new Request(url), env);
    const tag = fresh.headers.get('ETag');
    assert.equal(fresh.status, 200);
    for (const condition of [tag, `W/${tag}`, `"old-revision", W/${tag}`, '*']) {
      const matched = await worker.fetch(new Request(url, { headers: { 'If-None-Match': condition } }), env);
      assert.equal(matched.status, 304);
    }
    const missed = await worker.fetch(new Request(url, { headers: { 'If-None-Match': 'W/"old-revision"' } }), env);
    assert.equal(missed.status, 200);
  }
  assert.equal((await worker.fetch(new Request(origin + '/api/admin/cards'), env)).status, 503);
});

test('staging mode cannot run at the production origin', async () => {
  const APP_ORIGIN = 'https://atlas.shazin.dev';
  const result = await worker.fetch(new Request(APP_ORIGIN + '/api/cards'), { APP_ORIGIN, ATLAS_REHEARSAL: '1' });
  assert.equal(result.status, 503);
});

test('rehearsal mode guards production cards repo and production mode syncs live catalog', async () => {
  const { DB, sql } = createMemoryD1(['0001_catalog.sql', '0002_accounts.sql', '0011_user_themes.sql']);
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
  sql.prepare('INSERT INTO catalog_versions(sha,catalog) VALUES (?, ?)').run(oldSha, '{}');
  sql.prepare('INSERT INTO catalog_head VALUES (1, ?, 0)').run(oldSha);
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
  assert.deepEqual(sql.prepare('SELECT sha FROM catalog_versions').all().map(row => row.sha), [liveSha]);
  assert.equal(synced.art_verified, 1);
  const pinned = JSON.parse(synced.catalog);
  assert.ok(pinned.resources[0].url.includes(`/${liveSha}/`));
});
