import { RESOURCES } from './catalog.js';
import { totalCardCost } from './card-search.js';
import { fallbackCardName } from './dom.js';
import { hypergeometricAtLeast } from './hand-sim.js';

export const DECK_PREVIEW_FORMAT = 2;
export const ANALYTICS_COLORS = {
  Blood: '#da9f6e', Heart: '#e56862', Brain: '#917fe5', Soul: '#42bf8c', Eye: '#e8e9ed',
  Multi: '#def060', Unknown: '#8791a3',
};
export const countCards = entries => entries.reduce((total, card) => total + card.count, 0);
export function cardIdentity(card) {
  const organs = RESOURCES.filter(organ => card.resources?.includes(organ));
  return organs.length >= 3 ? 'Multi' : organs.join(' + ') || 'Unknown';
}
export function identityColors(identity) {
  return identity.split(' + ').map(organ => ANALYTICS_COLORS[organ]);
}
export function identityBackground(identity) {
  const [left, right] = identityColors(identity);
  return right ? `linear-gradient(90deg in oklab, ${left} 14%, ${right} 86%)` : left;
}
const rank = key => RESOURCES.includes(key) ? RESOURCES.indexOf(key) : RESOURCES.length;
const byIdentity = (a, b) => rank(a) - rank(b) || a.localeCompare(b);
export function deckAnalytics(main, cardMeta) {
  const cards = (Array.isArray(main) ? main : Object.entries(main || {}))
    .filter(([, count]) => Number.isSafeInteger(Number(count)) && Number(count) > 0)
    .map(([path, count]) => {
      const card = cardMeta?.(path);
      return { ...card, path, name: card?.name || fallbackCardName(path), count: Number(count),
        totalCost: card ? totalCardCost(card) : null, identity: cardIdentity(card || {}) };
    });
  const total = countCards(cards);
  const known = cards.filter(card => card.totalCost !== null);
  const knownTotal = countCards(known);
  const creations = countCards(cards.filter(card => card.type?.startsWith('Creation')));
  const schemes = countCards(cards.filter(card => card.type === 'Scheme'));
  const low = countCards(known.filter(card => card.totalCost <= 2));
  const high = countCards(known.filter(card => card.totalCost >= 4));
  const average = knownTotal ? known.reduce((sum, card) => sum + card.totalCost * card.count, 0) / knownTotal : null;
  const maxCost = Math.max(0, ...known.map(card => card.totalCost));
  const odds = [creations, schemes, low, high].map((n, i) => hypergeometricAtLeast(total, n, Math.min(5, total), i === 3 ? 2 : 1));
  function breakdown(mode = 'all') {
    const pool = cards.filter(card => mode === 'all' || (mode === 'creation' ? card.type?.startsWith('Creation') : card.type === 'Scheme'));
    const identities = [...new Set(pool.map(card => card.identity))].sort(byIdentity);
    const bins = Array.from({ length: maxCost + 1 }, (_, cost) => {
      const entries = pool.filter(card => card.totalCost === cost);
      return { label: String(cost), cards: entries, count: countCards(entries),
        segments: identities.map(identity => ({ identity, count: countCards(entries.filter(card => card.identity === identity)) })).filter(segment => segment.count) };
    });
    const demand = RESOURCES.map(organ => [organ, pool.reduce((sum, card) => sum + (Number(card.cost?.[organ]) || 0) * card.count, 0)])
      .filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1]);
    return { bins, identities, demand, missing: countCards(pool.filter(card => card.totalCost === null)) };
  }
  return { cards, total, creations, schemes, low, average, odds, breakdown };
}
