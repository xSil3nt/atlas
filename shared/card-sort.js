import { MAIN_GROUPS, RESOURCES } from './catalog.js';
import { totalCardCost } from './card-search.js';

export const CARD_SORTS = {
  amount: 'Amount',
  resource: 'Resource',
  name: 'Alphabetical',
  cost: 'Cost',
  type: 'Card type',
  rarity: 'Rarity',
  might: 'Might',
  vigor: 'Vigor',
};

export const CARD_SORT_DIRECTIONS = {
  amount: ['high to low', 'low to high'],
  resource: ['Blood first', 'Blood last'],
  name: ['A to Z', 'Z to A'],
  cost: ['high to low', 'low to high'],
  type: ['A to Z', 'Z to A'],
  rarity: ['highest first', 'lowest first'],
  might: ['high to low', 'low to high'],
  vigor: ['high to low', 'low to high'],
};

export const DEFAULT_DESCENDING_SORTS = new Set(['amount', 'cost', 'rarity', 'might', 'vigor']);

export const RARITY_RANK = {
  Common: 0,
  Peculiar: 1,
  Exceptional: 2,
  Ingenious: 3,
};

export function availableSortsForMode(mode) {
  const keys = Object.keys(CARD_SORTS);
  return mode === 'pack' ? keys : keys.filter(key => key !== 'amount');
}

function organRank(card) {
  if (card?.deck === 'corpse' || card?.resourceType) {
    const tier = card.resourceType === 'common' ? 0 : 1;
    const organ = RESOURCES.indexOf(card.resources?.[0]);
    return tier * 10 + (organ === -1 ? RESOURCES.length : organ);
  }
  const groupIdx = MAIN_GROUPS.indexOf(card?.group);
  if (groupIdx !== -1) return groupIdx;
  if (card?.resources?.length > 1) return RESOURCES.length;
  const resIdx = RESOURCES.indexOf(card?.resources?.[0]);
  return resIdx === -1 ? RESOURCES.length + 1 : resIdx;
}

export function sortCatalogCards(cards, { sort = 'resource', reversed = false, getOwned = () => Infinity } = {}) {
  const list = Array.isArray(cards) ? [...cards] : [];

  list.sort((a, b) => {
    if (sort === 'might' || sort === 'vigor') {
      const aVal = a?.[sort];
      const bVal = b?.[sort];
      const aMissing = aVal == null;
      const bMissing = bVal == null;
      if (aMissing && bMissing) return (a.name ?? '').localeCompare(b.name ?? '');
      if (aMissing) return 1;
      if (bMissing) return -1;
      const order = (Number(bVal) - Number(aVal)) || (a.name ?? '').localeCompare(b.name ?? '');
      return reversed ? -order : order;
    }

    let order = 0;
    switch (sort) {
      case 'amount': {
        const aCopies = getOwned(a);
        const bCopies = getOwned(b);
        order = aCopies === bCopies ? 0 : aCopies > bCopies ? -1 : 1;
        break;
      }
      case 'resource':
        order = organRank(a) - organRank(b);
        break;
      case 'cost':
        order = totalCardCost(b) - totalCardCost(a);
        break;
      case 'type':
        order = (a.type ?? '').localeCompare(b.type ?? '');
        break;
      case 'rarity':
        order = (RARITY_RANK[b.rarity] ?? -1) - (RARITY_RANK[a.rarity] ?? -1);
        break;
      case 'name':
      default:
        order = 0;
        break;
    }

    order ||= (a.name ?? '').localeCompare(b.name ?? '');
    return reversed ? -order : order;
  });

  return list;
}
