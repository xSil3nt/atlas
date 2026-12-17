import { buildDoubleElimBracket } from './bracket.js';

/**
 * Return a new array with the item at `fromIndex` moved to `toIndex`, or `null` on invalid/no-op input.
 */
export function reorderSeeds(userIds, fromIndex, toIndex) {
  if (!Array.isArray(userIds)
      || !Number.isInteger(fromIndex) || !Number.isInteger(toIndex)
      || fromIndex < 0 || fromIndex >= userIds.length
      || toIndex < 0 || toIndex >= userIds.length
      || fromIndex === toIndex) {
    return null;
  }
  const next = [...userIds];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

/**
 * Return a new array with `userIdA` and `userIdB` swapped, or `null` if invalid or identical.
 */
export function swapSeeds(userIds, userIdA, userIdB) {
  if (!Array.isArray(userIds) || !userIdA || !userIdB || userIdA === userIdB) {
    return null;
  }
  const idxA = userIds.indexOf(userIdA);
  const idxB = userIds.indexOf(userIdB);
  if (idxA === -1 || idxB === -1) return null;
  const next = [...userIds];
  [next[idxA], next[idxB]] = [next[idxB], next[idxA]];
  return next;
}

/**
 * Resolve the list reorder target index and visual drop indicator edge from row rects and pointer Y.
 */
export function resolveListDropTarget(rects, clientY, fromIndex) {
  if (!Array.isArray(rects) || rects.length < 2
      || !Number.isInteger(fromIndex) || fromIndex < 0 || fromIndex >= rects.length) {
    return { targetIndex: fromIndex, indicatorIndex: null, edge: null };
  }

  let slot = rects.length;
  for (let idx = 0; idx < rects.length; idx += 1) {
    const mid = (rects[idx].top + rects[idx].bottom) / 2;
    if (clientY < mid) {
      slot = idx;
      break;
    }
  }

  const targetIndex = slot > fromIndex ? slot - 1 : slot;
  if (targetIndex === fromIndex) {
    return { targetIndex: fromIndex, indicatorIndex: null, edge: null };
  }

  if (slot < rects.length) {
    return { targetIndex, indicatorIndex: slot, edge: 'before' };
  }
  return { targetIndex, indicatorIndex: rects.length - 1, edge: 'after' };
}

/**
 * Return whether a bracket match represents an initial Round 1 seeded slot.
 */
export function isInitialSeedMatch(match, playerCount) {
  if (!match || !Number.isInteger(playerCount) || playerCount < 2) return false;
  return playerCount === 2
    ? match.matchId === 'GF-1'
    : match.bracket === 'winners' && match.round === 1;
}

/**
 * Build an optimistic open-event detail payload with renumbered seeds and recomputed preview bracket.
 */
export function buildOptimisticSeedDetail(detail, nextIds) {
  if (!detail?.event || detail.event.status !== 'open'
      || !Array.isArray(detail.players) || !Array.isArray(nextIds)
      || nextIds.length !== detail.players.length) {
    return null;
  }

  const byId = new Map(detail.players.map(player => [player.userId, player]));
  if (new Set(nextIds).size !== detail.players.length || nextIds.some(id => !byId.has(id))) {
    return null;
  }

  const players = nextIds.map((id, index) => ({
    ...byId.get(id),
    seed: index + 1,
  }));
  const me = detail.me
    ? { ...detail.me, seed: players.find(p => p.userId === detail.me.userId)?.seed ?? detail.me.seed }
    : null;
  const preview = buildDoubleElimBracket(players.map(p => ({ userId: p.userId, seed: p.seed })));

  return {
    ...detail,
    players,
    me,
    matches: preview.matches.map(match => ({ ...match, isPreview: true })),
    placements: preview.placements,
    championId: preview.championId,
  };
}
