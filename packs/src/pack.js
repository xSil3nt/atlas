import { repoUrl } from '../../shared/cards-source.js';

export { CARDS_BASE, repoUrl } from '../../shared/cards-source.js';

export const rarities = ['Common', 'Peculiar', 'Exceptional', 'Ingenious'];
export const CATALOG_URL = '/api/cards';
export const keyFor = path => path.replaceAll('\\', '/').normalize('NFC');

export function catalogFrom(metadata) {
  const records = metadata?.decks && Array.isArray(metadata.resources)
    ? [...Object.values(metadata.decks).flat(), ...metadata.resources]
    : metadata?.cards;
  if (!Array.isArray(records)) throw new Error('The cards repo metadata must contain a cards array.');

  const keys = new Set();
  const cards = records.map(card => {
    if (!card || typeof card.path !== 'string' || !card.path || typeof card.name !== 'string') {
      throw new Error('Invalid card identity in the cards repo metadata.');
    }
    const key = keyFor(card.path);
    if (keys.has(key)) throw new Error(`Duplicate card path: ${key}`);
    keys.add(key);
    if (!rarities.includes(card.rarity)) throw new Error(`Missing or invalid rarity in the cards repo for ${card.name}.`);
    if (!['main', 'corpse'].includes(card.deck)) throw new Error(`Invalid deck in the cards repo for ${card.name}.`);
    const resource = card.deck === 'corpse';
    if (resource && (card.group !== 'Resource' || !['Common Corpse', 'Peculiar Corpse'].includes(card.type))) {
      throw new Error(`Invalid corpse classification in the cards repo for ${card.name}.`);
    }
    return {
      ...card,
      key,
      path: key,
      back: metadata.backs?.[resource ? 'resource' : 'main'],
      resource,
      corpse: resource && card.type === 'Peculiar Corpse',
    };
  });

  for (const rarity of [...rarities, 'Peculiar Corpse']) {
    if (!poolFor(cards, rarity).length) throw new Error(`No eligible cards for ${rarity} in the cards repo.`);
  }
  return cards;
}

function poolFor(cards, role) {
  return cards.filter(card => (role === 'Peculiar Corpse' ? card.corpse : !card.resource && card.rarity === role));
}

export function rollRarities(random = Math.random) {
  const upgrade = () => (random() < 0.2 ? 'Ingenious' : 'Exceptional');
  const commonOrPeculiar = random() < 0.5 ? 'Common' : 'Peculiar';
  // A Peculiar in the mixed Common slot uses the pack's third Peculiar slot.
  const peculiarOrRare = commonOrPeculiar === 'Peculiar'
    ? upgrade()
    : (random() < 0.5 ? 'Peculiar' : upgrade());
  return [
    ...Array(6).fill('Common'),
    commonOrPeculiar,
    'Peculiar',
    'Peculiar',
    peculiarOrRare,
    upgrade(),
    'Peculiar Corpse',
  ];
}

export function makePack(cards, random = Math.random) {
  return rollRarities(random).map(slotRole => {
    const pool = poolFor(cards, slotRole);
    if (!pool.length) throw new Error(`No cards assigned to ${slotRole}.`);
    return { ...pool[Math.floor(random() * pool.length)], slotRole };
  });
}

export const cardUrl = card => card.url || repoUrl(card.path);
export const backUrl = card => card.back || repoUrl(card.resource ? 'resback.png' : 'mainback.png');
