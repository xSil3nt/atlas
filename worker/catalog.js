import { buildCardCatalog } from '../api/cards.js';
import { catalogFrom } from '../packs/src/pack.js';
import { FALLBACK_SHA, isCatalogSha, pinnedCardUrl, bundledCardUrl } from '../shared/cards-source.js';
import { json } from './http.js';

const headUrl = 'https://api.github.com/repos/xSil3nt/lifestitchr-cards/git/ref/heads/main';
const treeUrl = 'https://api.github.com/repos/xSil3nt/lifestitchr-cards/git/trees/';
const githubHeaders = { 'User-Agent': 'Lifestitchr-Atlas' };
const headQuery = `SELECT sha, checked_at, catalog, json_extract(catalog, '$.artVerified') AS art_verified
  FROM catalog_head JOIN catalog_versions USING (sha) WHERE singleton = 1`;

export function eventArtworkUrl(env, sha, path) {
  return env.ATLAS_REHEARSAL === '1' && sha === FALLBACK_SHA
    ? bundledCardUrl(path)
    : pinnedCardUrl(sha, path);
}

async function rehearsalCatalog(env, current) {
  if (current?.sha === FALLBACK_SHA && current.art_verified === 1) return current;
  const request = new Request(new URL('/catalog-fallback.json', env.APP_ORIGIN));
  const response = await env.ASSETS.fetch(request);
  if (!response.ok) throw Error('Rehearsal catalogue asset missing');
  const data = await response.json();
  if (data.sha !== FALLBACK_SHA) throw Error('Rehearsal catalogue revision mismatch');
  catalogFrom(data);
  delete data.stale;
  const catalog = JSON.stringify({ ...data, artVerified: true });
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO catalog_versions(sha, catalog) VALUES (?, ?)
      ON CONFLICT(sha) DO UPDATE SET catalog = excluded.catalog`).bind(FALLBACK_SHA, catalog),
    env.DB.prepare(`INSERT INTO catalog_head(singleton, sha, checked_at) VALUES (1, ?, unixepoch())
      ON CONFLICT(singleton) DO UPDATE SET sha = excluded.sha, checked_at = excluded.checked_at`).bind(FALLBACK_SHA),
  ]);
  return env.DB.prepare(headQuery).first();
}

async function verifyArt(sha, cards, request) {
  const response = await request(treeUrl + sha + '?recursive=1', { headers: githubHeaders, signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw Error('Card artwork tree unavailable');
  const data = await response.json();
  if (data.truncated || !Array.isArray(data.tree)) throw Error('Incomplete card artwork tree');
  const files = new Set(data.tree.filter(file => file.type === 'blob' && file.size > 0).map(file => file.path));
  if ([...cards.map(card => card.path), 'mainback.png', 'resback.png'].some(path => !files.has(path))) {
    throw Error('Card artwork is missing');
  }
}

export async function catalogAt(env, sha) {
  if (!isCatalogSha(sha)) return null;
  if (env.ATLAS_REHEARSAL === '1' && sha !== FALLBACK_SHA) return null;
  const version = await env.DB.prepare('SELECT catalog FROM catalog_versions WHERE sha = ?').bind(sha).first();
  if (!version) return null;
  const data = JSON.parse(version.catalog);
  for (const card of [...Object.values(data.decks).flat(), ...data.resources]) {
    card.url = eventArtworkUrl(env, sha, card.path);
  }
  data.backs = { main: eventArtworkUrl(env, sha, 'mainback.png'), resource: eventArtworkUrl(env, sha, 'resback.png') };
  return { ...data, sha };
}

function matchesCatalogTag(request, etag) {
  const condition = request.headers.get('If-None-Match');
  return condition === '*' || condition?.split(',').some(value => value.trim().replace(/^W\//, '') === etag);
}

export async function historicalCards(request, env, sha) {
  const etag = `"${sha}"`;
  const headers = { 'Cache-Control': 'public, max-age=86400, immutable', ETag: etag };
  const value = await catalogAt(env, sha);
  if (!value) return json({ error: 'Card revision unavailable.' }, 404);
  if (matchesCatalogTag(request, etag)) return new Response(null, { status: 304, headers });
  return json(value, 200, headers);
}

export async function syncCatalog(env, { force = false, request = fetch } = {}) {
  const current = await env.DB.prepare(headQuery).first();
  if (env.ATLAS_REHEARSAL === '1') return rehearsalCatalog(env, current);
  if (!force) {
    if (current?.art_verified === 1 && current.checked_at > Date.now() / 1000 - 300) return current;
    const lease = await env.DB.prepare(`INSERT INTO catalog_sync VALUES (1, unixepoch() + 30)
      ON CONFLICT(singleton) DO UPDATE SET retry_at = excluded.retry_at
      WHERE catalog_sync.retry_at <= unixepoch() RETURNING singleton`).first();
    if (!lease) return null;
  }
  const head = await request(headUrl, { headers: githubHeaders, signal: AbortSignal.timeout(5000) });
  if (!head.ok) throw Error('Catalog head unavailable');
  const sha = (await head.json())?.object?.sha;
  if (!isCatalogSha(sha)) throw Error('Invalid catalog revision');
  let catalog = current?.sha === sha && current.art_verified === 1 ? current.catalog : null;
  if (!catalog) {
    const source = await request(pinnedCardUrl(sha, 'metadata.json'), { signal: AbortSignal.timeout(5000) });
    if (!source.ok) throw Error('Catalog metadata unavailable');
    const data = buildCardCatalog(await source.json(), path => sha === FALLBACK_SHA
      ? bundledCardUrl(path) : pinnedCardUrl(sha, path));
    const cards = catalogFrom(data);
    await verifyArt(sha, cards, request);
    catalog = JSON.stringify({ ...data, sha, artVerified: true });
  }
  const checkedAt = Math.floor(Date.now() / 1000);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO catalog_versions(sha, catalog) VALUES (?, ?)
      ON CONFLICT(sha) DO UPDATE SET catalog = excluded.catalog
      WHERE json_extract(catalog_versions.catalog, '$.artVerified') IS NOT 1`).bind(sha, catalog),
    env.DB.prepare(`INSERT INTO catalog_head(singleton, sha, checked_at) VALUES (1, ?, ?)
      ON CONFLICT(singleton) DO UPDATE SET sha = excluded.sha, checked_at = excluded.checked_at
      WHERE catalog_head.sha = ? OR catalog_head.sha = excluded.sha`).bind(sha, checkedAt, current?.sha ?? null),
  ]);
  return env.DB.prepare(headQuery).first();
}

export async function cards(request, env) {
  let record;
  try {
    record = await syncCatalog(env);
  } catch {
    // The browser serves the bundled copy when the authority is unavailable.
  }
  if (!record) return json({ error: 'Current cards are temporarily unavailable.' }, 503);
  const headers = {
    'Content-Type': 'application/json',
    'Cache-Control': 'public, max-age=60',
    ETag: `"${record.sha}"`,
  };
  if (matchesCatalogTag(request, headers.ETag)) return new Response(null, { status: 304, headers });
  return new Response(record.catalog, { headers });
}
