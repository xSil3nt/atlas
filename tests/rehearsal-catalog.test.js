import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { buildCardCatalog } from '../api/cards.js';
import { bundledCardUrl, FALLBACK_SHA } from '../shared/cards-source.js';
import { catalogAt, syncCatalog } from '../worker/catalog.js';
import worker from '../worker/index.js';

const origin = 'https://atlas-v2-sandbox.atlas-fixture.workers.dev';

test('rehearsal starts from the verified bundled catalogue and never requests GitHub', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../migrations/0001_catalog.sql', import.meta.url), 'utf8'));
  function prepare(sql, values = []) {
    const query = db.prepare(sql);
    return {
      first: async () => query.get(...values) ?? null,
      run: async () => query.run(...values),
      bind: (...parameters) => prepare(sql, parameters),
    };
  }
  const raw = JSON.parse(readFileSync(new URL('./fixtures/cards-metadata.json', import.meta.url), 'utf8'));
  const catalog = buildCardCatalog(raw, bundledCardUrl);
  const env = {
    APP_ORIGIN: origin,
    ATLAS_REHEARSAL: '1',
    DB: { prepare, batch: statements => Promise.all(statements.map(statement => statement.run())) },
    ASSETS: { fetch: request => {
      assert.equal(new URL(request.url).pathname, '/catalog-fallback.json');
      return Response.json({ ...catalog, stale: true, sha: FALLBACK_SHA });
    } },
  };
  const result = await syncCatalog(env, { request: () => assert.fail('Rehearsal contacted GitHub') });
  assert.equal(result.sha, FALLBACK_SHA);
  assert.equal(result.art_verified, 1);
  assert.equal(JSON.parse(result.catalog).stale, undefined);
  const pinned = await catalogAt(env, FALLBACK_SHA);
  assert.equal(pinned.backs.main, '/catalog-art/mainback.png');
  assert.equal(await catalogAt(env, 'a'.repeat(40)), null);
  for (const path of ['/api/cards', '/api/cards/' + FALLBACK_SHA]) {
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

test('rehearsal mode cannot run at the production origin', async () => {
  const APP_ORIGIN = 'https://atlas.shazin.dev';
  const result = await worker.fetch(new Request(APP_ORIGIN + '/api/cards'), { APP_ORIGIN, ATLAS_REHEARSAL: '1' });
  assert.equal(result.status, 503);
});
