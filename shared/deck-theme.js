import { RESOURCES } from './catalog.js';
import { totalCardCost } from './card-search.js';

export const DEFAULT_THEME_COLOR = '#6366f1';

export const ORGAN_COLORS = {
  Blood: '#f4956a',
  Heart: '#dc2626',
  Brain: '#9333ea',
  Soul: '#16a34a',
  Eye: '#cbd5e1',
  Multi: '#6366f1',
};

export function isHexColor(value) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

function positiveEntries(section) {
  if (!section || typeof section !== 'object') return [];
  const list = Array.isArray(section) ? section : Object.entries(section);
  return list.filter(([path, count]) => typeof path === 'string' && path.trim() && Number(count) > 0)
    .map(([path, count]) => [path, Number(count)]);
}

function isCreationType(type) {
  return type === 'Creation' || type === 'Creation?';
}

function typeSortRank(card) {
  if (!card) return 2;
  if (isCreationType(card.type)) return 0;
  if (card.type === 'Scheme') return 1;
  return 2;
}

export function computeDeckSummary(deck, cardMeta = null) {
  const mainEntries = positiveEntries(deck?.contents?.main ?? deck?.main);
  const resourceEntries = positiveEntries(deck?.contents?.resource ?? deck?.resource);
  const lookup = typeof cardMeta === 'function' ? cardMeta : () => null;

  const organTotals = Object.fromEntries(RESOURCES.map(organ => [organ, 0]));
  const costBuckets = [
    { label: '0', cost: 0, count: 0 },
    { label: '1', cost: 1, count: 0 },
    { label: '2', cost: 2, count: 0 },
    { label: '3', cost: 3, count: 0 },
    { label: '4', cost: 4, count: 0 },
    { label: '5', cost: 5, count: 0 },
    { label: '6+', cost: 6, count: 0 },
  ];

  let mainTotal = 0;
  let resourceTotal = 0;
  let creations = 0;
  let schemes = 0;
  let costSum = 0;
  let costCardCount = 0;

  for (const [path, count] of mainEntries) {
    mainTotal += count;
    const card = lookup(path);
    if (card) {
      if (isCreationType(card.type)) creations += count;
      else if (card.type === 'Scheme') schemes += count;

      let addedFromCost = false;
      for (const organ of RESOURCES) {
        const amt = Number(card.cost?.[organ] || 0);
        if (amt > 0) {
          organTotals[organ] += amt * count;
          addedFromCost = true;
        }
      }
      if (!addedFromCost && RESOURCES.includes(card.group)) {
        organTotals[card.group] += count;
      }

      const cost = Math.max(0, Math.round(totalCardCost(card)));
      costBuckets[cost >= 6 ? 6 : cost].count += count;
      costSum += cost * count;
      costCardCount += count;
    } else {
      const prefix = path.split('/')[0];
      if (RESOURCES.includes(prefix)) {
        organTotals[prefix] += count;
      }
    }
  }

  for (const [, count] of resourceEntries) {
    resourceTotal += count;
  }

  const activeOrgans = RESOURCES
    .map(organ => [organ, organTotals[organ]])
    .filter(([, weight]) => weight > 0)
    .sort(([organA, weightA], [organB, weightB]) => (
      (weightB - weightA) || (RESOURCES.indexOf(organA) - RESOURCES.indexOf(organB))
    ));

  const primaryOrgan = activeOrgans[0]?.[0] ?? null;
  const secondaryOrgan = activeOrgans[1]?.[0] ?? null;
  const themeColor = primaryOrgan ? ORGAN_COLORS[primaryOrgan] : DEFAULT_THEME_COLOR;
  const avgCost = costCardCount > 0 ? costSum / costCardCount : null;

  return {
    mainTotal,
    resourceTotal,
    creations,
    schemes,
    organTotals,
    activeOrgans,
    primaryOrgan,
    secondaryOrgan,
    themeColor,
    costBuckets,
    avgCost,
  };
}

export function selectShowcaseCards(deck, cardMeta = null, limit = 5) {
  if (!Number.isFinite(limit) || limit <= 0) return [];
  const mainEntries = positiveEntries(deck?.contents?.main ?? deck?.main);
  const resourceEntries = positiveEntries(deck?.contents?.resource ?? deck?.resource);
  const lookup = typeof cardMeta === 'function' ? cardMeta : () => null;

  const explicitCover = typeof deck?.cover === 'string' && deck.cover.trim() ? deck.cover.trim() : null;
  const coverPath = explicitCover || mainEntries[0]?.[0] || resourceEntries[0]?.[0] || null;
  if (!coverPath) return [];

  const selected = [coverPath];
  const seen = new Set(selected);

  const sortedMain = mainEntries
    .filter(([path]) => !seen.has(path))
    .sort(([pathA, countA], [pathB, countB]) => {
      if (countB !== countA) return countB - countA;
      const cardA = lookup(pathA);
      const cardB = lookup(pathB);
      const peculiarDiff = (cardB?.rarity === 'Peculiar' ? 1 : 0) - (cardA?.rarity === 'Peculiar' ? 1 : 0);
      if (peculiarDiff !== 0) return peculiarDiff;
      const costDiff = totalCardCost(cardB) - totalCardCost(cardA);
      if (costDiff !== 0) return costDiff;
      const typeDiff = typeSortRank(cardA) - typeSortRank(cardB);
      if (typeDiff !== 0) return typeDiff;
      const nameA = cardA?.name || pathA;
      const nameB = cardB?.name || pathB;
      return nameA.localeCompare(nameB) || pathA.localeCompare(pathB);
    });

  for (const [path] of sortedMain) {
    if (selected.length >= limit) break;
    selected.push(path);
    seen.add(path);
  }

  if (selected.length < limit) {
    const sortedResources = resourceEntries
      .filter(([path]) => !seen.has(path))
      .sort(([pathA, countA], [pathB, countB]) => {
        if (countB !== countA) return countB - countA;
        const cardA = lookup(pathA);
        const cardB = lookup(pathB);
        const nameA = cardA?.name || pathA;
        const nameB = cardB?.name || pathB;
        return nameA.localeCompare(nameB) || pathA.localeCompare(pathB);
      });

    for (const [path] of sortedResources) {
      if (selected.length >= limit) break;
      selected.push(path);
      seen.add(path);
    }
  }

  return selected;
}
