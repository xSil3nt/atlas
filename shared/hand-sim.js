import { fallbackCardName } from './dom.js';
import { identity } from './inventory.js';

function clampStartSize(value, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(10, Math.trunc(num)));
}

export function expandDeckSection(counts, cardMeta = null) {
  const entries = Object.entries(counts || {})
    .map(([rawPath, count]) => [identity({ path: rawPath }), Number(count)])
    .filter(([path, count]) => path && Number.isSafeInteger(count) && count > 0)
    .sort(([a], [b]) => a.localeCompare(b));

  const instances = [];
  for (const [path, count] of entries) {
    const card = cardMeta?.(path) || { path, name: fallbackCardName(path) };
    for (let i = 0; i < count; i += 1) {
      instances.push({
        instanceId: `${path}#${i}`,
        path,
        card,
      });
    }
  }
  return instances;
}

export function shuffleCards(cards, random = Math.random) {
  const copy = Array.isArray(cards) ? [...cards] : [];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function logChoose(n, k) {
  if (k < 0 || k > n) return -Infinity;
  let sum = 0;
  const m = Math.min(k, n - k);
  for (let i = 1; i <= m; i += 1) {
    sum += Math.log(n - m + i) - Math.log(i);
  }
  return sum;
}

export function hypergeometricAtLeast(population, successes, draws, minHits = 1) {
  if (minHits <= 0) return 1;
  if (population <= 0 || successes <= 0 || draws <= 0) return 0;
  if (minHits > successes || minHits > draws) return 0;
  if (draws >= population) return successes >= minHits ? 1 : 0;

  if (minHits === 1) {
    if (draws > population - successes) return 1;
    let miss = 1;
    for (let i = 0; i < draws; i += 1) {
      miss *= (population - successes - i) / (population - i);
    }
    return Math.max(0, Math.min(1, 1 - miss));
  }

  const totalLog = logChoose(population, draws);
  const startK = Math.max(0, draws - (population - successes));
  const endK = Math.min(minHits - 1, successes, draws);
  let missSum = 0;
  for (let k = startK; k <= endK; k += 1) {
    missSum += Math.exp(logChoose(successes, k) + logChoose(population - successes, draws - k) - totalLog);
  }
  return Math.max(0, Math.min(1, 1 - missSum));
}

export function createHandSession({
  main = {},
  resource = {},
  cardMeta = null,
  mainStart = 5,
  resourceStart = 2,
  random = Math.random,
} = {}) {
  const baseMain = expandDeckSection(main, cardMeta);
  const baseResource = expandDeckSection(resource, cardMeta);

  let startMainCount = clampStartSize(mainStart, 5);
  let startResourceCount = clampStartSize(resourceStart, 2);
  let turn = 1;
  let mulligans = 0;
  let mainLibrary = [];
  let mainHand = [];
  let resourceLibrary = [];
  let resourceDrawn = [];

  function drawFrom(library, target, count) {
    const drawn = [];
    for (let i = 0; i < count && library.length > 0; i += 1) {
      const next = { ...library.shift(), drawnTurn: turn };
      target.push(next);
      drawn.push(next);
    }
    return drawn;
  }

  function newHand(overrides = {}) {
    if (overrides.mainStart !== undefined) startMainCount = clampStartSize(overrides.mainStart, startMainCount);
    if (overrides.resourceStart !== undefined) startResourceCount = clampStartSize(overrides.resourceStart, startResourceCount);
    turn = 1;
    mulligans = 0;
    mainLibrary = shuffleCards(baseMain, random);
    resourceLibrary = shuffleCards(baseResource, random);
    mainHand = [];
    resourceDrawn = [];
    drawFrom(mainLibrary, mainHand, startMainCount);
    drawFrom(resourceLibrary, resourceDrawn, startResourceCount);
    return getState();
  }

  function mulliganAll() {
    turn = 1;
    mainLibrary = shuffleCards([...mainLibrary, ...mainHand], random);
    mainHand = [];
    drawFrom(mainLibrary, mainHand, startMainCount);
    if (resourceDrawn.length > startResourceCount) {
      const excess = resourceDrawn.splice(startResourceCount);
      resourceLibrary = shuffleCards([...resourceLibrary, ...excess], random);
    }
    mulligans += 1;
    return getState();
  }

  function mulliganSelected(instanceIds = []) {
    const selected = new Set(instanceIds);
    const kept = [];
    const returned = [];
    for (const card of mainHand) {
      if (selected.has(card.instanceId)) returned.push(card);
      else kept.push(card);
    }
    if (!returned.length) return getState();
    mainLibrary = shuffleCards([...mainLibrary, ...returned], random);
    mainHand = kept;
    drawFrom(mainLibrary, mainHand, returned.length);
    mulligans += 1;
    return getState();
  }

  function drawMain(count = 1) {
    return drawFrom(mainLibrary, mainHand, Math.max(0, Math.trunc(count)));
  }

  function drawResource(count = 1) {
    return drawFrom(resourceLibrary, resourceDrawn, Math.max(0, Math.trunc(count)));
  }

  function nextTurn() {
    turn += 1;
    drawMain(1);
    drawResource(1);
    return getState();
  }

  function getState() {
    return {
      turn,
      mulligans,
      mainStart: startMainCount,
      resourceStart: startResourceCount,
      mainTotal: baseMain.length,
      resourceTotal: baseResource.length,
      mainRemaining: mainLibrary.length,
      resourceRemaining: resourceLibrary.length,
      mainHand: [...mainHand],
      resourceDrawn: [...resourceDrawn],
    };
  }

  function getDrawOdds(section = 'main') {
    const base = section === 'resource' ? baseResource : baseMain;
    const drawn = section === 'resource' ? resourceDrawn : mainHand;
    const library = section === 'resource' ? resourceLibrary : mainLibrary;
    const startDraws = section === 'resource' ? startResourceCount : startMainCount;

    const totalDeck = base.length;
    const remainingDeck = library.length;
    const byPath = new Map();

    for (const item of base) {
      const existing = byPath.get(item.path);
      if (existing) existing.totalCopies += 1;
      else byPath.set(item.path, { path: item.path, card: item.card, totalCopies: 1, inHand: 0 });
    }
    for (const item of drawn) {
      const entry = byPath.get(item.path);
      if (entry) entry.inHand += 1;
    }

    const openDraws = Math.min(startDraws, totalDeck);
    const turn3Draws = Math.min(startDraws + 2, totalDeck);

    return [...byPath.values()]
      .map(entry => {
        const remainingCopies = Math.max(0, entry.totalCopies - entry.inHand);
        return {
          ...entry,
          remainingCopies,
          remainingDeck,
          openingChance: hypergeometricAtLeast(totalDeck, entry.totalCopies, openDraws, 1),
          byTurn3Chance: hypergeometricAtLeast(totalDeck, entry.totalCopies, turn3Draws, 1),
          nextDrawChance: remainingDeck > 0 ? remainingCopies / remainingDeck : 0,
        };
      })
      .sort((a, b) => (b.totalCopies - a.totalCopies) || (a.card?.name ?? a.path).localeCompare(b.card?.name ?? b.path));
  }

  newHand();

  return {
    newHand,
    mulliganAll,
    mulliganSelected,
    drawMain,
    drawResource,
    nextTurn,
    getState,
    getDrawOdds,
  };
}
