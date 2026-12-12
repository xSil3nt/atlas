import { buildCardCatalog } from '../api/cards.js';
import { catalogFrom } from '../packs/src/pack.js';
import { FALLBACK_SHA, isCatalogSha, pinnedCardUrl, bundledCardUrl } from '../shared/cards-source.js';
import { json } from './http.js';

const headUrl = 'https://api.github.com/repos/xSil3nt/lifestitchr-cards/git/ref/heads/main';
const headQuery = 'SELECT sha, checked_at, catalog FROM catalog_head JOIN catalog_versions USING (sha) WHERE singleton = 1';

export async function syncCatalog(env, { force = false, request = fetch } = {}) {
  const current = await env.DB.prepare(headQuery).first();
  if (!force) {
    if (current?.checked_at > Date.now() / 1000 - 300) return current;
    const lease = await env.DB.prepare(`INSERT INTO catalog_sync VALUES (1, unixepoch() + 30)
      ON CONFLICT(singleton) DO UPDATE SET retry_at = excluded.retry_at
      WHERE catalog_sync.retry_at <= unixepoch() RETURNING singleton`).first();
    if (!lease) return null;
  }
  const head = await request(headUrl, { headers: { 'User-Agent': 'Lifestitchr-Atlas' }, signal: AbortSignal.timeout(5000) });
  if (!head.ok) throw Error('Catalog head unavailable');
  const sha = (await head.json())?.object?.sha;
  if (!isCatalogSha(sha)) throw Error('Invalid catalog revision');
  let catalog = current?.sha === sha ? current.catalog : null;
  if (!catalog) {
    const source = await request(pinnedCardUrl(sha, 'metadata.json'), { signal: AbortSignal.timeout(5000) });
    if (!source.ok) throw Error('Catalog metadata unavailable');
    const data = buildCardCatalog(await source.json(), path => sha === FALLBACK_SHA
      ? bundledCardUrl(path) : pinnedCardUrl(sha, path));
    catalogFrom(data);
    catalog = JSON.stringify({ ...data, sha });
  }
  const checkedAt = Math.floor(Date.now() / 1000);
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO catalog_versions(sha, catalog) VALUES (?, ?)').bind(sha, catalog),
    env.DB.prepare(`INSERT INTO catalog_head(singleton, sha, checked_at) VALUES (1, ?, ?)
      ON CONFLICT(singleton) DO UPDATE SET sha = excluded.sha, checked_at = excluded.checked_at
      WHERE catalog_head.sha = ? OR catalog_head.sha = excluded.sha`).bind(sha, checkedAt, current?.sha ?? null),
  ]);
  return env.DB.prepare(headQuery).first();
}

export async function cards(request, env) {
  let record;
  try {
    const current = await env.DB.prepare(headQuery).first();
    if (current && current.checked_at > Date.now() / 1000 - 300) record = current;
    else record = await syncCatalog(env);
  } catch {
    // The browser serves the bundled copy when the authority is unavailable.
  }
  if (!record) return json({ error: 'Current cards are temporarily unavailable.' }, 503);
  const headers = {
    'Content-Type': 'application/json',
    'Cache-Control': 'public, max-age=60',
    ETag: `"${record.sha}"`,
  };
  if (request.headers.get('If-None-Match') === headers.ETag) return new Response(null, { status: 304, headers });
  return new Response(record.catalog, { headers });
}
