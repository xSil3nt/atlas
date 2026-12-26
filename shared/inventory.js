import { MODE_IDS as MODES } from './modes.js';

export { MODES };
export const MAX_LIMITED_PACKS = 6;
export const STORAGE_KEY = 'atlas-modes-v1';

export const identity = card => String(card.path || '').replaceAll('\\', '/').normalize('NFC');

export function counts(value) {
  const map = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return Object.fromEntries(
    Object.entries(map)
      .filter(([key, count]) => key && Number.isSafeInteger(count) && count > 0)
      .map(([key, count]) => [key, Math.min(count, 1_000_000)]),
  );
}

export function readState(storage, key = STORAGE_KEY) {
  try {
    const raw = storage.getItem(key);
    if (!raw) return { state: null };
    const saved = JSON.parse(raw);
    if (
      saved?.version !== 1
      || typeof saved.mode !== 'string'
      || !saved.inventory
      || !saved.decks
      || typeof saved.decks !== 'object'
      || Array.isArray(saved.decks)
    ) {
      throw new Error('Invalid saved state');
    }

    const inventory = counts(saved.inventory);
    const totalOwned = Object.values(inventory).reduce((sum, n) => sum + n, 0);
    const rawOpened = Number.isSafeInteger(saved.packsOpened) ? saved.packsOpened : Math.ceil(totalOwned / 12);
    const packsOpened = Math.min(MAX_LIMITED_PACKS, Math.max(0, rawOpened));
    const decks = Object.fromEntries(
      MODES.map(mode => [mode, { main: counts(saved.decks[mode]?.main), resource: counts(saved.decks[mode]?.resource) }]),
    );

    return {
      state: {
        version: 1,
        mode: MODES.includes(saved.mode) ? saved.mode : 'normal',
        inventory,
        packsOpened,
        decks,
      },
    };
  } catch {
    return { state: null, failed: true };
  }
}

export const availableCopies = (card, inventory) => (
  card.resourceType === 'common' ? Infinity : inventory[identity(card)] || 0
);

export function limitDeck(cards, requested, inventory, maxSize, copyLimit) {
  const result = {};
  const valid = counts(requested);
  let remaining = maxSize;

  for (const card of cards) {
    const key = identity(card);
    const owned = inventory ? availableCopies(card, inventory) : Infinity;
    const count = Math.min(valid[key] || 0, copyLimit(card), owned, remaining);
    if (count > 0) {
      result[card.url] = count;
      remaining -= count;
    }
  }
  return result;
}

export function grant(inventory, cards) {
  const next = { ...inventory };
  for (const card of cards) {
    const key = identity(card);
    if (key) next[key] = Math.min((next[key] || 0) + 1, 1_000_000);
  }
  return next;
}

export function totalCards(section) {
  return Object.values(section || {}).reduce((sum, count) => sum + Number(count || 0), 0);
}
