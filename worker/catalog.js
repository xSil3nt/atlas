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
const headQuery = 'SELECT sha, checked_at, catalog FROM current_catalog WHERE singleton = 1';

async function replaceCatalog(env, sha, catalog, previousSha) {
  // A slow refresh must not overwrite a newer catalog saved by the editor.
  await env.DB.prepare(`INSERT INTO current_catalog(singleton, sha, checked_at, catalog)
    VALUES (1, ?, unixepoch(), ?)
    ON CONFLICT(singleton) DO UPDATE SET
      sha = excluded.sha, checked_at = excluded.checked_at, catalog = excluded.catalog
    WHERE current_catalog.sha = ? OR current_catalog.sha = excluded.sha`)
    .bind(sha, catalog, previousSha ?? null).run();
  return env.DB.prepare(headQuery).first();
}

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
  if (current?.sha === FALLBACK_SHA) return current;
  const request = new Request(new URL('/catalog-fallback.json', env.APP_ORIGIN));
  const response = await env.ASSETS.fetch(request);
  if (!response.ok) throw new Error('Fallback catalog asset missing');
  const data = await response.json();
  if (data.sha !== FALLBACK_SHA) throw new Error('Fallback catalog revision mismatch');
  catalogFrom(data);
  delete data.stale;
  return replaceCatalog(env, FALLBACK_SHA, JSON.stringify(data), current?.sha);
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

function matchesCatalogTag(request, etag) {
  const condition = request.headers.get('If-None-Match');
  return condition === '*' || condition?.split(',').some(value => value.trim().replace(/^W\//, '') === etag);
}

export async function syncCatalog(env, { force = false, request = fetch, token = null } = {}) {
  const current = await env.DB.prepare(headQuery).first();
  if (useBundledCatalog(env)) return fallbackCatalog(env, current);
  if (!force) {
    if (current?.checked_at > Date.now() / 1000 - 60) return current;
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
  if (current?.sha === sha) {
    await env.DB.prepare('UPDATE current_catalog SET checked_at = unixepoch() WHERE singleton = 1 AND sha = ?').bind(sha).run();
    return env.DB.prepare(headQuery).first();
  }
  const source = await request(pinnedCardUrl(sha, 'metadata.json'), { headers: githubHeaders, signal: AbortSignal.timeout(5000) });
  if (!source.ok) throw new Error('Catalog metadata unavailable');
  const data = buildCardCatalog(await source.json(), path => pinnedCardUrl(sha, path));
  await verifyArt(sha, catalogFrom(data), request, apiHeaders);
  return replaceCatalog(env, sha, JSON.stringify({ ...data, sha }), current?.sha);
}

export async function latestCatalogRecord(env) {
  let record = null;
  try {
    record = await syncCatalog(env);
  } catch {
    // Fall back to the latest persisted catalog version when GitHub is unreachable.
  }
  if (!record?.catalog) {
    record = await env.DB.prepare(headQuery).first();
  }
  if (!useBundledCatalog(env) && record?.checked_at < Date.now() / 1000 - 90) return null;
  return record;
}

export async function cards(request, env) {
  const record = await latestCatalogRecord(env);
  if (!record) return json({ error: 'Current cards are temporarily unavailable.' }, 503);
  const headers = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-cache',
    ETag: `"${record.sha}"`,
  };
  if (matchesCatalogTag(request, headers.ETag)) return new Response(null, { status: 304, headers });
  return new Response(record.catalog, { headers });
}
