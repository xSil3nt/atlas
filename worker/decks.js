import { MODE_IDS } from '../shared/modes.js';
import { normalizeDeckSection } from '../shared/deck-rules.js';
import { bodyJson, digest, randomToken, requireUser } from './auth.js';
import { HttpError, json } from './http.js';

const MAX_CONTENT = 64_000;
const MAX_POOL = 24_000;
const ownDeck = `SELECT id, owner, mode, name, description, cover, share_token,
  revision, contents, casual_pool, packs_opened, catalog_sha, updated_at FROM decks WHERE id = ? AND owner = ?`;

function cleanText(value, label, max, required = false) {
  if (typeof value !== 'string') throw new HttpError(400, `Invalid ${label}.`);
  const text = value.trim();
  if ((required && !text) || text.length > max) throw new HttpError(400, `Check ${label}.`);
  return text;
}

function cleanDeck(body) {
  if (!MODE_IDS.includes(body.mode)) throw new HttpError(400, 'Choose an Atlas mode.');
  const main = normalizeDeckSection('main', body.contents?.main ?? {});
  const resource = normalizeDeckSection('resource', body.contents?.resource ?? {});
  if (main.errors.length || resource.errors.length) throw new HttpError(400, 'Check the deck card counts.');
  const contents = { main: main.deck, resource: resource.deck };
  if (JSON.stringify(contents).length > MAX_CONTENT) throw new HttpError(413, 'This deck is too large to save.');
  const poolResult = normalizeDeckSection('pool', body.casualPool ?? {});
  if (poolResult.errors.length) throw new HttpError(400, 'Check the Limited pool counts.');
  const pool = poolResult.deck;
  if (JSON.stringify(pool).length > MAX_POOL) throw new HttpError(413, 'This Limited pool is too large to save.');
  const catalogSha = body.catalogSha == null ? null : body.catalogSha;
  if (catalogSha !== null && (typeof catalogSha !== 'string' || !/^[a-f\d]{40,64}$/i.test(catalogSha))) {
    throw new HttpError(400, 'The catalog revision is invalid.');
  }
  const cover = body.cover == null ? null : cleanText(body.cover, 'cover', 1000);
  const packsOpened = body.packsOpened == null ? 0 : body.packsOpened;
  if (!Number.isSafeInteger(packsOpened) || packsOpened < 0 || packsOpened > 6) throw new HttpError(400, 'Limited pack progress must be from 0 to 6.');
  return { mode: body.mode, name: cleanText(body.name, 'deck name', 80, true),
    description: cleanText(body.description ?? '', 'description', 2000),
    cover, contents, casualPool: pool, packsOpened, catalogSha };
}

function deckView(row) {
  return { id: row.id, mode: row.mode, name: row.name, description: row.description,
    cover: row.cover, shareToken: row.share_token, revision: row.revision,
    contents: JSON.parse(row.contents), casualPool: JSON.parse(row.casual_pool), packsOpened: row.packs_opened, catalogSha: row.catalog_sha,
    updatedAt: row.updated_at };
}

function shareView(row) {
  return { id: row.id, mode: row.mode, name: row.name, description: row.description, cover: row.cover,
    revision: row.revision, contents: JSON.parse(row.contents), catalogSha: row.catalog_sha,
    updatedAt: row.updated_at, author: row.author || null };
}

function operationKey(value) {
  if (typeof value !== 'string' || !/^[\w:.-]{1,160}$/.test(value)) throw new HttpError(400, 'A valid operation key is required.');
  return value;
}

async function existingOperation(env, owner, key, payloadHash) {
  const row = await env.DB.prepare('SELECT payload_hash, result FROM deck_operations WHERE owner = ? AND operation_key = ?')
    .bind(owner, key).first();
  if (!row) return null;
  if (row.payload_hash !== payloadHash) throw new HttpError(409, 'This operation key was already used for different changes.');
  return JSON.parse(row.result);
}

async function createDeck(env, user, body) {
  const key = operationKey(body.operationKey);
  const data = cleanDeck(body);
  const importKey = body.importKey == null ? null : cleanText(body.importKey, 'import key', 160, true);
  const hash = await digest(JSON.stringify({ ...data, importKey }));
  const prior = await existingOperation(env, user.id, key, hash);
  if (prior) return json({ deck: prior, duplicate: true });
  if (importKey) {
    const imported = await env.DB.prepare(`SELECT d.* FROM deck_imports i JOIN decks d ON d.id = i.deck_id
      WHERE i.owner = ? AND i.import_key = ?`).bind(user.id, importKey).first();
    if (imported) return json({ deck: deckView(imported), duplicate: true });
  }
  const id = randomToken();
  const shareToken = randomToken();
  const result = {
    id,
    mode: data.mode,
    name: data.name,
    description: data.description,
    cover: data.cover,
    shareToken,
    revision: 1,
    contents: data.contents,
    casualPool: data.casualPool,
    packsOpened: data.packsOpened,
    catalogSha: data.catalogSha,
    updatedAt: Math.floor(Date.now() / 1000),
  };
  const statements = [
    env.DB.prepare(`INSERT INTO decks(id, owner, mode, name, description, cover, share_token, revision, contents, casual_pool, packs_opened, catalog_sha)
      SELECT ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ? WHERE EXISTS
      (SELECT 1 FROM users WHERE id = ? AND status = 'active')`)
      .bind(id, user.id, data.mode, data.name, data.description, data.cover, shareToken, JSON.stringify(data.contents), JSON.stringify(data.casualPool), data.packsOpened, data.catalogSha, user.id),
    env.DB.prepare(`INSERT INTO deck_versions(deck_id, revision, mode, name, description, cover, contents, casual_pool, packs_opened, catalog_sha)
      SELECT id, 1, mode, name, description, cover, contents, casual_pool, packs_opened, catalog_sha FROM decks WHERE id = ? AND owner = ?`).bind(id, user.id),
    env.DB.prepare('INSERT INTO deck_imports(owner, import_key, deck_id) SELECT ?, ?, ? WHERE ? IS NOT NULL').bind(user.id, importKey, id, importKey),
    env.DB.prepare('INSERT INTO deck_operations(owner, operation_key, payload_hash, deck_id, result) VALUES (?, ?, ?, ?, ?)')
      .bind(user.id, key, hash, id, JSON.stringify(result)),
  ];
  let done;
  try {
    done = await env.DB.batch(statements);
  } catch (error) {
    const duplicate = await existingOperation(env, user.id, key, hash);
    if (duplicate) return json({ deck: duplicate, duplicate: true });
    if (importKey) {
      const imported = await env.DB.prepare(`SELECT d.* FROM deck_imports i JOIN decks d ON d.id = i.deck_id
        WHERE i.owner = ? AND i.import_key = ?`).bind(user.id, importKey).first();
      if (imported) return json({ deck: deckView(imported), duplicate: true });
    }
    throw error;
  }
  if (done[0]?.meta?.changes !== 1) throw new HttpError(401, 'Sign in again.');
  return json({ deck: result });
}

const editable = ['mode', 'name', 'description', 'cover', 'contents', 'casualPool', 'packsOpened', 'catalogSha'];
async function mutateDeck(env, user, id, body, { forceCheckpoint = false } = {}) {
  const key = operationKey(body.operationKey);
  const hash = await digest(JSON.stringify(body));
  const prior = await existingOperation(env, user.id, key, hash);
  if (prior) return json({ deck: prior, duplicate: true });
  if (!Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 1) throw new HttpError(400, 'The saved revision is required.');
  const current = await env.DB.prepare(ownDeck).bind(id, user.id).first();
  if (!current) throw new HttpError(404, 'Deck not found.');
  if (current.revision !== body.expectedRevision) return json({ error: 'This deck changed elsewhere. Reload it before saving.', current: deckView(current) }, 409);
  const next = deckView(current);
  if (editable.some(field => Object.hasOwn(body, field))) {
    const patch = cleanDeck({ ...next, ...body, mode: body.mode ?? next.mode,
      contents: body.contents ?? next.contents, casualPool: body.casualPool ?? next.casualPool,
      packsOpened: body.packsOpened ?? next.packsOpened });
    Object.assign(next, patch);
  }
  next.revision = current.revision + 1;
  next.updatedAt = Math.floor(Date.now() / 1000);
  const previous = deckView(current);
  const identical = ['mode', 'name', 'description', 'cover', 'contents', 'casualPool', 'packsOpened', 'catalogSha']
    .every(field => JSON.stringify(next[field]) === JSON.stringify(previous[field]));
  if (identical && !forceCheckpoint) throw new HttpError(400, 'There are no deck changes to save.');
  const serializedContents = JSON.stringify(next.contents);
  const serializedPool = JSON.stringify(next.casualPool);
  const result = next;
  const marker = env.DB.prepare(`INSERT INTO deck_operations(owner, operation_key, payload_hash, deck_id, result)
    SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM decks WHERE id = ? AND owner = ? AND revision = ?)
    ON CONFLICT(owner, operation_key) DO NOTHING`)
    .bind(user.id, key, hash, id, JSON.stringify(result), id, user.id, current.revision);
  const update = env.DB.prepare(`UPDATE decks SET mode=?, name=?, description=?, cover=?,
    revision=?, contents=?, casual_pool=?, packs_opened=?, catalog_sha=?, updated_at=unixepoch()
    WHERE id=? AND owner=? AND revision=? AND EXISTS
      (SELECT 1 FROM deck_operations WHERE owner=? AND operation_key=? AND payload_hash=? AND deck_id=?)`)
    .bind(next.mode, next.name, next.description, next.cover,
      next.revision, serializedContents, serializedPool, next.packsOpened, next.catalogSha, id, user.id, current.revision,
      user.id, key, hash, id);
  const checkpoint = env.DB.prepare(`INSERT INTO deck_versions(deck_id, revision, mode, name, description, cover, contents, casual_pool, packs_opened, catalog_sha)
    SELECT id, revision, mode, name, description, cover, contents, casual_pool, packs_opened, catalog_sha FROM decks
    WHERE id=? AND owner=? AND revision=? AND EXISTS
      (SELECT 1 FROM deck_operations WHERE owner=? AND operation_key=? AND payload_hash=? AND deck_id=?)`)
    .bind(id, user.id, next.revision, user.id, key, hash, id);
  const trim = env.DB.prepare(`DELETE FROM deck_versions WHERE deck_id=? AND revision NOT IN
    (SELECT revision FROM deck_versions WHERE deck_id=? ORDER BY revision DESC LIMIT 20)`).bind(id, id);
  const done = await env.DB.batch([marker, update, checkpoint, trim]);
  if (done[1]?.meta?.changes !== 1) {
    const duplicate = await existingOperation(env, user.id, key, hash);
    if (duplicate) return json({ deck: duplicate, duplicate: true });
    const latest = await env.DB.prepare(ownDeck).bind(id, user.id).first();
    return json({ error: 'This deck changed elsewhere. Reload it before saving.', current: latest ? deckView(latest) : null }, 409);
  }
  return json({ deck: result });
}

async function routeOwned(request, env, url, user, id, tail) {
  const row = await env.DB.prepare(ownDeck).bind(id, user.id).first();
  if (!row) throw new HttpError(404, 'Deck not found.');
  if (!tail && request.method === 'GET') return json({ deck: deckView(row) });
  if (!tail && request.method === 'PATCH') {
    await requireUser(request, env, { write: true });
    const body = await bodyJson(request, 96_000);
    return mutateDeck(env, user, id, body);
  }
  if (!tail && request.method === 'DELETE') {
    await requireUser(request, env, { write: true });
    await env.DB.prepare('DELETE FROM decks WHERE id=? AND owner=?').bind(id, user.id).run();
    return json({ deleted: true });
  }
  if (tail === 'versions' && request.method === 'GET') {
    const versions = await env.DB.prepare(`SELECT revision, mode, name, description, cover, contents, casual_pool, packs_opened, catalog_sha, created_at
      FROM deck_versions WHERE deck_id=? ORDER BY revision DESC LIMIT 20`).bind(id).all();
    return json({ versions: versions.results.map(v => ({
      revision: v.revision, mode: v.mode, name: v.name, description: v.description,
      cover: v.cover, contents: JSON.parse(v.contents),
      casualPool: JSON.parse(v.casual_pool), packsOpened: v.packs_opened,
      catalogSha: v.catalog_sha, createdAt: v.created_at,
    })) });
  }
  if (tail === 'restore' && request.method === 'POST') {
    await requireUser(request, env, { write: true });
    const body = await bodyJson(request);
    const source = await env.DB.prepare(`SELECT revision, mode, name, description, cover, contents, casual_pool, packs_opened, catalog_sha
      FROM deck_versions WHERE deck_id=? AND revision=?`).bind(id, body.revision).first();
    if (!source) throw new HttpError(404, 'Deck version not found.');
    return mutateDeck(env, user, id, {
      mode: source.mode,
      name: source.name,
      description: source.description,
      cover: source.cover,
      contents: JSON.parse(source.contents),
      casualPool: JSON.parse(source.casual_pool),
      packsOpened: source.packs_opened,
      catalogSha: source.catalog_sha,
      expectedRevision: body.expectedRevision,
      operationKey: body.operationKey,
    }, { forceCheckpoint: true });
  }
  if (tail === 'copy' && request.method === 'POST') {
    await requireUser(request, env, { write: true });
    const body = await bodyJson(request);
    return createDeck(env, user, { ...deckView(row), ...body, mode: body.mode ?? row.mode, operationKey: body.operationKey,
      contents: body.contents ?? JSON.parse(row.contents), casualPool: body.casualPool ?? JSON.parse(row.casual_pool), importKey: null });
  }
  throw new HttpError(404, 'Not found.');
}

export async function loadSharedDeck(env, shareToken) {
  const row = await env.DB.prepare(`SELECT d.id, d.mode, d.name, d.description, d.cover, d.revision, d.contents, d.catalog_sha, d.updated_at,
      u.display_name AS author
    FROM decks d
    LEFT JOIN users u ON u.id = d.owner
    WHERE d.share_token = ?`).bind(shareToken).first();
  return row ? shareView(row) : null;
}

export async function decksRoute(request, env, url) {
  const path = url.pathname;
  const shared = /^\/api\/shared-decks\/([a-f0-9]{64})$/.exec(path);
  if (shared && request.method === 'GET') {
    const deck = await loadSharedDeck(env, shared[1]);
    if (!deck) throw new HttpError(404, 'Shared deck not found.');
    return json({ deck });
  }
  if (!path.startsWith('/api/decks')) return undefined;
  const user = await requireUser(request, env);
  if (path === '/api/decks' && request.method === 'GET') {
    const after = url.searchParams.get('after');
    const cursor = /^(\d{1,12}):([a-f0-9]{64})$/.exec(after || '');
    if (after && !cursor) throw new HttpError(400, 'Invalid deck cursor.');
    const time = cursor ? Number(cursor[1]) : Number.MAX_SAFE_INTEGER;
    const rows = await env.DB.prepare(`SELECT * FROM decks WHERE owner=?
      AND (updated_at < ? OR (updated_at = ? AND id > ?))
      ORDER BY updated_at DESC, id LIMIT 50`).bind(user.id, time, time, cursor?.[2] ?? '').all();
    const last = rows.results.at(-1);
    return json({ decks: rows.results.map(deckView), after: rows.results.length === 50 ? `${last.updated_at}:${last.id}` : null });
  }
  if (path === '/api/decks' && request.method === 'POST') {
    await requireUser(request, env, { write: true });
    return createDeck(env, user, await bodyJson(request, 96_000));
  }
  const match = /^\/api\/decks\/([a-f0-9]{64})(?:\/(versions|restore|copy))?$/.exec(path);
  if (!match) throw new HttpError(404, 'Not found.');
  return routeOwned(request, env, url, user, match[1], match[2] || null);
}
