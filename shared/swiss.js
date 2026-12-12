const DEFAULT_SCORING = Object.freeze({ win: 3, draw: 1, loss: 0 });

function scoringValues(scoring = DEFAULT_SCORING) {
  const value = { ...DEFAULT_SCORING, ...scoring };
  if (!Object.values(value).every(Number.isFinite) || value.win < value.draw || value.draw < value.loss) {
    throw new TypeError('Scoring must be finite with win >= draw >= loss');
  }
  return value;
}

function stableSeed(player) {
  return Number.isFinite(player.seed) ? player.seed : Number.MAX_SAFE_INTEGER;
}

function seededRank(id, seed) {
  const value = `${String(seed ?? '')}:${String(id)}`;
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function stablePlayers(players) {
  return [...players].sort((a, b) => stableSeed(a) - stableSeed(b) || String(a.id).localeCompare(String(b.id)));
}

function resultFor(match, playerId) {
  if (match.result === 'draw') return 'draw';
  if (match.result === 'bye' && match.player2Id == null && match.player1Id === playerId) return 'win';
  if (match.winnerId == null) return null;
  return match.winnerId === playerId ? 'win' : 'loss';
}

function opponentId(match, playerId) {
  if (match.player1Id === playerId) return match.player2Id;
  if (match.player2Id === playerId) return match.player1Id;
  return undefined;
}

/** Rebuild match points and opponent match-win percentage from recorded results. */
export function standings(players, matches, { scoring = DEFAULT_SCORING } = {}) {
  const points = scoringValues(scoring);
  const rows = new Map(players.map(player => [player.id, {
    id: player.id, seed: player.seed, matchPoints: 0, omw: 0, matchesPlayed: 0,
    byes: player.byes ?? 0, opponents: [],
  }]));

  for (const match of matches) {
    if (match.result == null && match.winnerId == null) continue;
    const first = rows.get(match.player1Id);
    if (!first) continue;
    const secondId = opponentId(match, first.id);
    const second = secondId == null ? null : rows.get(secondId);
    const firstResult = resultFor(match, first.id);
    if (!firstResult) continue;
    first.matchPoints += points[firstResult];
    first.matchesPlayed += 1;
    if (match.result === 'bye' || secondId == null) first.byes += 1;
    if (second) {
      const secondResult = resultFor(match, second.id);
      if (!secondResult) continue;
      second.matchPoints += points[secondResult];
      second.matchesPlayed += 1;
      first.opponents.push(second.id);
      second.opponents.push(first.id);
    }
  }

  const percentages = new Map([...rows].map(([id]) => {
    const played = matches.filter(match => opponentId(match, id) != null &&
      (match.winnerId != null || match.result === 'draw'));
    const earned = played.reduce((sum, match) => sum + points[resultFor(match, id)], 0);
    const maximum = played.length * points.win;
    return [id, maximum > 0 ? earned / maximum : 0];
  }));

  const result = [...rows.values()].map(row => ({
    ...row,
    omw: row.opponents.length
      ? row.opponents.reduce((sum, id) => sum + percentages.get(id), 0) / row.opponents.length
      : 0,
  }));
  return result.sort((a, b) => b.matchPoints - a.matchPoints || b.omw - a.omw ||
    stableSeed(a) - stableSeed(b) || String(a.id).localeCompare(String(b.id)));
}

function pairKey(pairs, seedIndex) {
  return pairs.map(([a, b]) => [seedIndex.get(a), seedIndex.get(b)].sort((x, y) => x - y).join(':'))
    .sort().join('|');
}

/** Build a deterministic Swiss round. `nodeLimit` bounds the rematch-avoidance search. */
export function pairRound(players, matches, { round, seed, nodeLimit = 50000, scoring = DEFAULT_SCORING } = {}) {
  if (!Number.isSafeInteger(round) || round < 1) throw new TypeError('round must be a positive integer');
  if (!Number.isSafeInteger(nodeLimit) || nodeLimit < 1) throw new TypeError('nodeLimit must be positive');
  const table = standings(players, matches, { scoring });
  const rank = new Map(players.map(player => [player.id, Number.isFinite(player.seed)
    ? [0, player.seed, String(player.id)]
    : [1, seededRank(player.id, seed), String(player.id)]]));
  table.sort((a, b) => b.matchPoints - a.matchPoints || b.omw - a.omw ||
    rank.get(a.id)[0] - rank.get(b.id)[0] || rank.get(a.id)[1] - rank.get(b.id)[1] ||
    rank.get(a.id)[2].localeCompare(rank.get(b.id)[2]));
  const order = table.map(row => row.id);
  const seedIndex = new Map(order.map((id, index) => [id, index]));
  const ids = [...order];
  let bye = null;
  if (ids.length % 2) {
    const priorByes = new Map(table.map(row => [row.id, row.byes]));
    const selected = [...ids].reverse().sort((a, b) => priorByes.get(a) - priorByes.get(b) ||
      seedIndex.get(b) - seedIndex.get(a))[0];
    bye = selected;
    ids.splice(ids.indexOf(selected), 1);
  }

  const rematchKeys = new Set();
  for (const match of matches) {
    if (match.player2Id != null && (match.winnerId != null || match.result === 'draw')) {
      rematchKeys.add(JSON.stringify([match.player1Id, match.player2Id].sort()));
    }
  }
  const rematched = (a, b) => rematchKeys.has(JSON.stringify([a, b].sort()));
  const score = new Map(table.map(row => [row.id, row.matchPoints]));
  let nodes = 0;
  let best = null;

  function search(remaining, pairs, rematchesFound, gap) {
    if (++nodes > nodeLimit) return;
    if (!remaining.length) {
      const key = pairKey(pairs, seedIndex);
      const candidate = { pairs: pairs.map(pair => [...pair]), rematches: rematchesFound, gap, key };
      if (!best || candidate.rematches < best.rematches ||
        candidate.rematches === best.rematches && candidate.gap < best.gap ||
        candidate.rematches === best.rematches && candidate.gap === best.gap && candidate.key < best.key) best = candidate;
      return;
    }
    const first = remaining[0];
    const candidates = remaining.slice(1).sort((a, b) =>
      Math.abs(score.get(first) - score.get(a)) - Math.abs(score.get(first) - score.get(b)) ||
      seedIndex.get(a) - seedIndex.get(b));
    for (const other of candidates) {
      const nextRematches = rematchesFound + Number(rematched(first, other));
      if (best && nextRematches > best.rematches) continue;
      const next = remaining.filter(id => id !== first && id !== other);
      search(next, [...pairs, [first, other]], nextRematches,
        gap + Math.abs(score.get(first) - score.get(other)));
      if (nodes > nodeLimit) return;
    }
  }
  search(ids, [], 0, 0);

  const pairs = best?.pairs || [];
  const rematches = pairs.filter(([a, b]) => rematched(a, b)).map(([player1Id, player2Id]) => ({ player1Id, player2Id }));
  return {
    round,
    seed: seed ?? null,
    pairs: [...pairs.map(([player1Id, player2Id]) => ({ player1Id, player2Id })),
      ...(bye == null ? [] : [{ player1Id: bye, player2Id: null, bye: true }])],
    conflict: rematches.length > 0 || !best,
    rematches,
    searchComplete: nodes <= nodeLimit,
  };
}
