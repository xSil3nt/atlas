import { MAIN_GROUPS, RESOURCES } from './catalog.js';
import { totalCardCost } from './card-search.js';

export const DECK_GROUP_MODES = [
  { id: 'added', label: 'Added' },
  { id: 'type', label: 'Type' },
  { id: 'cost', label: 'Cost' },
  { id: 'organ', label: 'Organ' },
];

const countSum = list => list.reduce((sum, entry) => sum + Number(entry?.count || 0), 0);
const byCostThenName = (a, b) => (totalCardCost(a) - totalCardCost(b)) || (a.name ?? '').localeCompare(b.name ?? '');

export function groupDeckEntries(entries, mode = 'added') {
  const list = Array.isArray(entries) ? entries.filter(entry => Number(entry?.count || 0) > 0) : [];
  if (!list.length) return [];

  if (mode === 'type') {
    const buckets = [
      { key: 'creations', label: 'Creations', cards: [] },
      { key: 'schemes', label: 'Schemes', cards: [] },
      { key: 'other', label: 'Other', cards: [] },
    ];
    for (const entry of list) {
      if (entry.type === 'Creation' || entry.type === 'Creation?') buckets[0].cards.push(entry);
      else if (entry.type === 'Scheme') buckets[1].cards.push(entry);
      else buckets[2].cards.push(entry);
    }
    return buckets
      .filter(bucket => bucket.cards.length > 0)
      .map(bucket => {
        const cards = [...bucket.cards].sort(byCostThenName);
        return { key: bucket.key, label: bucket.label, icon: null, count: countSum(cards), cards };
      });
  }

  if (mode === 'cost') {
    const byCost = new Map();
    for (const entry of list) {
      const cost = totalCardCost(entry);
      if (!byCost.has(cost)) byCost.set(cost, []);
      byCost.get(cost).push(entry);
    }
    return [...byCost.entries()]
      .sort(([a], [b]) => a - b)
      .map(([cost, cards]) => {
        const sorted = [...cards].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
        return { key: `cost-${cost}`, label: `Cost ${cost}`, icon: null, count: countSum(sorted), cards: sorted };
      });
  }

  if (mode === 'organ') {
    const byGroup = new Map();
    for (const entry of list) {
      const key = MAIN_GROUPS.includes(entry.group) ? entry.group : 'Other';
      if (!byGroup.has(key)) byGroup.set(key, []);
      byGroup.get(key).push(entry);
    }
    const orderedKeys = [...MAIN_GROUPS, 'Other'];
    return orderedKeys
      .filter(key => byGroup.has(key))
      .map(key => {
        const cards = [...byGroup.get(key)].sort(byCostThenName);
        return {
          key: `organ-${key.toLowerCase()}`,
          label: key,
          icon: RESOURCES.includes(key) ? `/tokens/${key.toLowerCase()}.png` : null,
          count: countSum(cards),
          cards,
        };
      });
  }

  return [{
    key: 'all',
    label: null,
    icon: null,
    count: countSum(list),
    cards: [...list],
  }];
}
