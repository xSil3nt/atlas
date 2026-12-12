import { MODE_IDS } from './modes.js';
import { counts, identity, MAX_LIMITED_PACKS } from './inventory.js';

export const LOCAL_DECKS_KEY = 'atlas-deck-library-v1';
export const LOCAL_DECKS_VERSION = 1;

export function safeLocalStorage() {
  try { return globalThis.localStorage; } catch { return null; }
}

export function accountDecksKey(accountId) {
  return `atlas-deck-library-account-v1:${encodeURIComponent(String(accountId))}`;
}

export function readAccountDeckState(accountId, storage = safeLocalStorage()) {
  try {
    const raw = storage?.getItem(accountDecksKey(accountId));
    if (!raw) return { decks: [], pending: [], conflicts: [], failed: false };
    const value = JSON.parse(raw);
    if (value?.version !== 1 || !Array.isArray(value.decks) || !Array.isArray(value.pending)) throw Error('Invalid account deck cache');
    return { decks: value.decks, pending: value.pending, conflicts: Array.isArray(value.conflicts) ? value.conflicts : [], failed: false };
  } catch (error) { return { decks: [], pending: [], conflicts: [], failed: true, error }; }
}

export function writeAccountDeckState(accountId, state, storage = safeLocalStorage()) {
  try {
    storage?.setItem(accountDecksKey(accountId), JSON.stringify({ version: 1, decks: state.decks || [], pending: state.pending || [], conflicts: state.conflicts || [] }));
    return { ok: true };
  } catch (error) { return { ok: false, error }; }
}

export function clearAccountDeckCache(accountId, storage = safeLocalStorage()) {
  try {
    storage?.removeItem(accountDecksKey(accountId));
    return { ok: true };
  } catch (error) { return { ok: false, error }; }
}

const clone = value => JSON.parse(JSON.stringify(value));
const validMode = mode => MODE_IDS.includes(mode) ? mode : 'normal';
const section = value => Object.fromEntries(Object.entries(counts(value)).map(([path, count]) => [identity({ path }), count])
  .filter(([path]) => path).sort(([a], [b]) => a.localeCompare(b)));

export function normalizeSavedDeck(deck = {}) {
  const now = new Date().toISOString();
  return {
    id: String(deck.id || ''),
    name: String(deck.name || 'Untitled deck').trim().slice(0, 80) || 'Untitled deck',
    mode: validMode(deck.mode),
    notes: String(deck.notes || '').slice(0, 4000),
    cover: deck.cover ? String(deck.cover).slice(0, 1000) : null,
    contents: { main: section(deck.contents?.main), resource: section(deck.contents?.resource) },
    casualPool: section(deck.casualPool),
    packsOpened: Math.min(MAX_LIMITED_PACKS, Math.max(0, Number.isSafeInteger(deck.packsOpened) ? deck.packsOpened : 0)),
    catalogSha: String(deck.catalogSha || ''),
    favorite: Boolean(deck.favorite),
    archivedAt: deck.archivedAt || null,
    cloudId: deck.cloudId || null,
    revision: Number.isSafeInteger(deck.revision) ? deck.revision : 0,
    updatedAt: deck.updatedAt || now,
  };
}

export function readLocalDecks(storage = safeLocalStorage()) {
  try {
    const raw = storage?.getItem(LOCAL_DECKS_KEY);
    if (!raw) return { decks: [], failed: false };
    const saved = JSON.parse(raw);
    if (saved?.version !== LOCAL_DECKS_VERSION || !Array.isArray(saved.decks)) throw Error('Invalid deck library');
    return { decks: saved.decks.map(normalizeSavedDeck), failed: false };
  } catch (error) {
    return { decks: [], failed: true, error };
  }
}

export function writeLocalDecks(decks, storage = safeLocalStorage()) {
  try {
    storage?.setItem(LOCAL_DECKS_KEY, JSON.stringify({ version: LOCAL_DECKS_VERSION, decks: decks.map(normalizeSavedDeck) }));
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}

export function createLocalDeck(input, { id = globalThis.crypto?.randomUUID?.() || `deck-${Date.now()}-${Math.random().toString(36).slice(2)}` } = {}) {
  return normalizeSavedDeck({ ...input, id, updatedAt: new Date().toISOString() });
}

export function selectedImportPreview(decks, workingDeck) {
  const candidates = [...(decks || [])];
  const contents = workingDeck?.contents || workingDeck || {};
  const pool = workingDeck?.inventory || workingDeck?.casualPool || {};
  if (workingDeck && (Object.keys(contents.main || {}).length || Object.keys(contents.resource || {}).length || Object.keys(pool).length)) {
    candidates.push({ ...workingDeck, main: contents.main || {}, resource: contents.resource || {}, inventory: pool,
      id: 'current-working-deck', name: 'Current working deck', current: true });
  }
  return candidates.map(deck => ({
    id: String(deck.id), name: String(deck.name || 'Untitled deck'), mode: validMode(deck.mode), current: Boolean(deck.current),
    selected: true,
  }));
}

export function importKey(userId, localId) {
  return `guest-import:${String(userId)}:${String(localId)}`;
}

export async function snapshotImportId(deck) {
  const value = JSON.stringify(stableDeckContents(deck));
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    const hash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
    return `guest-current-${hash}`;
  }
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return `guest-current-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function stableDeckContents(deck) {
  const normalized = normalizeSavedDeck(deck);
  return clone({ mode: normalized.mode, contents: normalized.contents, casualPool: normalized.casualPool,
    packsOpened: normalized.packsOpened, catalogSha: normalized.catalogSha });
}
