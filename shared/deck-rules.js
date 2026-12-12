import { identity } from './inventory.js';

const MODES = {
  normal: { main: 40, resource: 20 },
  pack: { main: 25, resource: 10 },
  anarchy: { main: 40, resource: 20 },
};

export function deckSizes(mode) {
  return MODES[mode] ? { ...MODES[mode] } : null;
}

export function deckCopyLimit(mode, section, card) {
  const rules = MODES[mode];
  if (!rules || !['main', 'resource'].includes(section)) return 0;
  if (mode === 'anarchy') return rules[section];
  if (section === 'main') return mode === 'normal' ? 3 : rules.main;
  if (mode === 'normal' && card?.resourceType === 'peculiar') return 3;
  return rules.resource;
}

const entries = cards => (Array.isArray(cards) ? cards : []).filter(card => card && identity(card));

/** Convert path/count pairs to normalized paths, reporting malformed or duplicate keys. */
export function normalizeDeckSection(section, values) {
  const deck = {};
  const errors = [];
  if (!values || typeof values !== 'object') {
    return { deck, errors: [{ code: 'invalid_section', section }] };
  }
  const pairs = Array.isArray(values) ? values : Object.entries(values);
  for (const pair of pairs) {
    if (!Array.isArray(pair) || pair.length !== 2) {
      errors.push({ code: 'invalid_pair', section });
      continue;
    }
    const [rawPath, count] = pair;
    const path = identity({ path: rawPath });
    if (!path) {
      errors.push({ code: 'invalid_path', section, path: rawPath });
      continue;
    }
    if (Object.hasOwn(deck, path)) {
      errors.push({ code: 'duplicate_path', section, path });
      continue;
    }
    if (!Number.isSafeInteger(count) || count < 1) {
      errors.push({ code: 'invalid_count', section, path, count });
      continue;
    }
    deck[path] = count;
  }
  const sorted = Object.fromEntries(Object.entries(deck).sort(([a], [b]) => a.localeCompare(b)));
  return { deck: sorted, pairs: Object.entries(sorted), errors };
}

function catalogSections(catalog) {
  const main = Object.values(catalog?.decks || {}).flatMap(entries);
  const resource = entries(catalog?.resources);
  return { main, resource };
}

/** Validate an event submission without changing or trimming its contents. */
export function validateTournamentDeck({ mode, main, resource, catalog, inventory } = {}) {
  const mainResult = normalizeDeckSection('main', main);
  const resourceResult = normalizeDeckSection('resource', resource);
  const deck = { main: mainResult.deck, resource: resourceResult.deck };
  const errors = [...mainResult.errors, ...resourceResult.errors];
  const rules = MODES[mode];
  if (!rules) return { valid: false, errors: [...errors, { code: 'invalid_mode', mode }], deck };

  const catalogCards = catalogSections(catalog);
  const byPath = Object.fromEntries([
    ...catalogCards.main.map(card => [identity(card), { ...card, section: 'main' }]),
    ...catalogCards.resource.map(card => [identity(card), { ...card, section: 'resource' }]),
  ]);

  for (const section of ['main', 'resource']) {
    const list = catalogCards[section];
    const paths = new Set(list.map(identity));
    const total = Object.values(deck[section]).reduce((sum, count) => sum + count, 0);
    if (total !== rules[section]) errors.push({ code: 'wrong_size', section, expected: rules[section], actual: total });
    for (const [path, count] of Object.entries(deck[section])) {
      const card = byPath[path];
      if (!card) {
        errors.push({ code: 'unknown_path', section, path });
        continue;
      }
      if (!paths.has(path)) {
        errors.push({ code: 'wrong_section', section, path, expected: card.section });
        continue;
      }
      const copyLimit = mode === 'anarchy' || mode === 'pack'
        ? Infinity
        : deckCopyLimit(mode, section, card);
      if (count > copyLimit) errors.push({ code: 'copy_limit', section, path, limit: copyLimit, actual: count });

      const requiresOwnership = mode === 'pack' && (section === 'main' || card.resourceType === 'peculiar');
      if (requiresOwnership) {
        const owned = Number.isSafeInteger(inventory?.[path]) && inventory[path] > 0 ? inventory[path] : 0;
        if (count > owned) errors.push({ code: 'ownership_limit', section, path, owned, actual: count });
      }
    }
  }
  return { valid: errors.length === 0, errors, deck };
}
