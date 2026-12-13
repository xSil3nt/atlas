import { buildCardCatalog } from '../shared/catalog.js';
import { catalogFrom } from '../packs/src/pack.js';
import {
  bundledCardUrl,
  CARDS_BRANCH,
  CARDS_OWNER,
  CARDS_REPO,
  FALLBACK_SHA,
  isCatalogSha,
  pinnedCardUrl,
} from '../shared/cards-source.js';
import { createInstallationToken } from './card-git.js';
import { json } from './http.js';

const headUrl = `https://api.github.com/repos/${CARDS_OWNER}/${CARDS_REPO}/git/ref/heads/${CARDS_BRANCH}`;
const treeUrl = `https://api.github.com/repos/${CARDS_OWNER}/${CARDS_REPO}/git/trees/`;
const githubHeaders = { 'User-Agent': 'Lifestitchr-Atlas' };
const headQuery = `SELECT sha, checked_at, catalog, json_extract(catalog, '$.artVerified') AS art_verified
  FROM catalog_head JOIN catalog_versions USING (sha) WHERE singleton = 1`;

export function liveEditingEnabled(env) {
  return env.ATLAS_REHEARSAL === '1' && env.ATLAS_LIVE_CARD_EDITOR === '1' && CARDS_REPO !== 'lifestitchr-cards';
}

function useBundledCatalog(env) {
  return env.ATLAS_REHEARSAL === '1' && !liveEditingEnabled(env);
}

export function eventArtworkUrl(env, sha, path) {
  return useBundledCatalog(env) && sha === FALLBACK_SHA
    ? bundledCardUrl(path)
    : pinnedCardUrl(sha, path);
}

async function fallbackCatalog(env, current) {
  if (current?.sha === FALLBACK_SHA && current.art_verified === 1) return current;
  const request = new Request(new URL('/catalog-fallback.json', env.APP_ORIGIN));
  const response = await env.ASSETS.fetch(request);
  if (!response.ok) throw new Error('Fallback catalog asset missing');
  const data = await response.json();
  if (data.sha !== FALLBACK_SHA) throw new Error('Fallback catalog revision mismatch');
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

async function verifyArt(sha, cards, request, headers = githubHeaders) {
  const response = await request(treeUrl + sha + '?recursive=1', { headers, signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('Card artwork tree unavailable');
  const data = await response.json();
  if (data.truncated || !Array.isArray(data.tree)) throw new Error('Incomplete card artwork tree');
  const files = new Set(data.tree.filter(file => file.type === 'blob' && file.size > 0).map(file => file.path));
  if ([...cards.map(card => card.path), 'mainback.png', 'resback.png'].some(path => !files.has(path))) {
    throw new Error('Card artwork is missing');
  }
}

export async function catalogAt(env, sha) {
  if (!isCatalogSha(sha)) return null;
  if (useBundledCatalog(env) && sha !== FALLBACK_SHA) return null;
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

export async function syncCatalog(env, { force = false, request = fetch, token = null } = {}) {
  const current = await env.DB.prepare(headQuery).first();
  if (useBundledCatalog(env)) return fallbackCatalog(env, current);
  if (!force) {
    if (current?.art_verified === 1 && current.checked_at > Date.now() / 1000 - 300) return current;
    const lease = await env.DB.prepare(`INSERT INTO catalog_sync VALUES (1, unixepoch() + 30)
      ON CONFLICT(singleton) DO UPDATE SET retry_at = excluded.retry_at
      WHERE catalog_sync.retry_at <= unixepoch() RETURNING singleton`).first();
    if (!lease) return null;
  }
  if (!token && env.GITHUB_APP_ID && env.GITHUB_INSTALLATION_ID && env.GITHUB_APP_PRIVATE_KEY) {
    try {
      token = (await createInstallationToken(env, { fetchImpl: request })).token;
    } catch {
      // Unauthenticated fallback works for public card repos.
    }
  }
  const apiHeaders = token ? { ...githubHeaders, Authorization: `Bearer ${token}` } : githubHeaders;
  const head = await request(headUrl, { headers: apiHeaders, signal: AbortSignal.timeout(5000) });
  if (!head.ok) throw new Error('Catalog head unavailable');
  const sha = (await head.json())?.object?.sha;
  if (!isCatalogSha(sha)) throw new Error('Invalid catalog revision');
  let catalog = current?.sha === sha && current.art_verified === 1 ? current.catalog : null;
  if (!catalog) {
    const source = await request(pinnedCardUrl(sha, 'metadata.json'), { headers: githubHeaders, signal: AbortSignal.timeout(5000) });
    if (!source.ok) throw new Error('Catalog metadata unavailable');
    const data = buildCardCatalog(await source.json(), path => useBundledCatalog(env) && sha === FALLBACK_SHA
      ? bundledCardUrl(path) : pinnedCardUrl(sha, path));
    const cards = catalogFrom(data);
    await verifyArt(sha, cards, request, apiHeaders);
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

export async function latestCatalogRecord(env) {
  let record = null;
  try {
    record = await syncCatalog(env);
  } catch {
    // Fall back to the latest persisted catalog version when GitHub is unreachable.
  }
  if (!record?.catalog) {
    record = await env.DB.prepare(`SELECT sha, catalog FROM catalog_head
      JOIN catalog_versions USING (sha) WHERE singleton = 1`).first()
      ?? await env.DB.prepare('SELECT sha, catalog FROM catalog_versions LIMIT 1').first();
  }
  return record;
}

export async function cards(request, env) {
  let record;
  try {
    record = await syncCatalog(env);
  } catch {
    // Client falls back to its bundled catalog copy on 503.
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
