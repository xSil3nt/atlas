import { MODE_IDS } from './modes.js';
import { counts, identity, MAX_LIMITED_PACKS } from './inventory.js';

export const LOCAL_DECKS_KEY = 'atlas-deck-library-v1';
const LOCAL_DECKS_VERSION = 1;

export function safeLocalStorage() {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

export function accountDecksKey(accountId) {
  return `atlas-deck-library-account-v1:${encodeURIComponent(String(accountId))}`;
}

export function readAccountDeckState(accountId, storage = safeLocalStorage()) {
  try {
    const raw = storage?.getItem(accountDecksKey(accountId));
    if (!raw) return { decks: [], pending: [], conflicts: [], failed: false };
    const value = JSON.parse(raw);
    if (value?.version !== 1 || !Array.isArray(value.decks) || !Array.isArray(value.pending)) {
      throw new Error('Invalid account deck cache');
    }
    return {
      decks: value.decks,
      pending: value.pending,
      conflicts: Array.isArray(value.conflicts) ? value.conflicts : [],
      failed: false,
    };
  } catch (error) {
    return { decks: [], pending: [], conflicts: [], failed: true, error };
  }
}

export function writeAccountDeckState(accountId, state, storage = safeLocalStorage()) {
  try {
    storage?.setItem(accountDecksKey(accountId), JSON.stringify({
      version: 1,
      decks: state.decks || [],
      pending: state.pending || [],
      conflicts: state.conflicts || [],
    }));
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}

export function clearAccountDeckCache(accountId, storage = safeLocalStorage()) {
  try {
    storage?.removeItem(accountDecksKey(accountId));
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}

const validMode = mode => (MODE_IDS.includes(mode) ? mode : 'normal');

function section(value) {
  return Object.fromEntries(
    Object.entries(counts(value))
      .map(([path, count]) => [identity({ path }), count])
      .filter(([path]) => path)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

export function normalizeSavedDeck(deck = {}) {
  const now = new Date().toISOString();
  return {
    id: String(deck.id || ''),
    name: String(deck.name || 'Untitled deck').trim().slice(0, 80) || 'Untitled deck',
    mode: validMode(deck.mode),
    description: String(deck.description ?? deck.notes ?? '').slice(0, 2000),
    cover: deck.cover ? String(deck.cover).slice(0, 1000) : null,
    contents: {
      main: section(deck.contents?.main),
      resource: section(deck.contents?.resource),
    },
    casualPool: section(deck.casualPool),
    packsOpened: Math.min(MAX_LIMITED_PACKS, Math.max(0, Number.isSafeInteger(deck.packsOpened) ? deck.packsOpened : 0)),
    catalogSha: String(deck.catalogSha || ''),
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
    if (saved?.version !== LOCAL_DECKS_VERSION || !Array.isArray(saved.decks)) {
      throw new Error('Invalid deck library');
    }
    return { decks: saved.decks.map(normalizeSavedDeck), failed: false };
  } catch (error) {
    return { decks: [], failed: true, error };
  }
}

export function writeLocalDecks(decks, storage = safeLocalStorage()) {
  try {
    storage?.setItem(LOCAL_DECKS_KEY, JSON.stringify({
      version: LOCAL_DECKS_VERSION,
      decks: decks.map(normalizeSavedDeck),
    }));
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}

export function createLocalDeck(
  input,
  { id = globalThis.crypto?.randomUUID?.() || `deck-${Date.now()}-${Math.random().toString(36).slice(2)}` } = {},
) {
  return normalizeSavedDeck({ ...input, id, updatedAt: new Date().toISOString() });
}

export function importKey(userId, localId) {
  return `guest-import:${String(userId)}:${String(localId)}`;
}

export function stableDeckContents(deck) {
  const normalized = normalizeSavedDeck(deck);
  return {
    mode: normalized.mode,
    contents: normalized.contents,
    casualPool: normalized.casualPool,
    packsOpened: normalized.packsOpened,
    catalogSha: normalized.catalogSha,
  };
}
