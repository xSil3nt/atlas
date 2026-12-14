const BYE = '__BYE__';

export function seedOrder(size) {
  if (!Number.isInteger(size) || size < 2 || (size & (size - 1)) !== 0) {
    throw new RangeError('Bracket size must be a power of two >= 2.');
  }
  let order = [1, 2];
  for (let current = 4; current <= size; current *= 2) {
    const next = [];
    for (const seed of order) next.push(seed, current + 1 - seed);
    order = next;
  }
  return order;
}

export function buildTemplate(playerCount) {
  if (!Number.isInteger(playerCount) || playerCount < 2) return [];
  if (playerCount === 2) {
    return [{
      matchId: 'GF-1',
      bracket: 'finals',
      round: 1,
      position: 1,
      winnerTo: null,
      loserTo: null,
      initialSlots: [0, 1],
      isReset: false,
    }];
  }

  let size = 4;
  while (size < playerCount) size *= 2;
  const k = Math.log2(size);
  const losersRounds = 2 * (k - 1);
  const order = seedOrder(size);
  const template = [];

  for (let r = 1; r <= k; r += 1) {
    const count = size / (2 ** r);
    for (let pos = 1; pos <= count; pos += 1) {
      const winnerTo = r < k
        ? { matchId: `W${r + 1}-${Math.ceil(pos / 2)}`, slot: pos % 2 === 1 ? 1 : 2 }
        : { matchId: 'GF-1', slot: 1 };

      let loserTo;
      if (r === 1) {
        loserTo = { matchId: `L1-${Math.ceil(pos / 2)}`, slot: pos % 2 === 1 ? 1 : 2 };
      } else {
        const lr = 2 * (r - 1);
        const targetPos = r % 2 === 0
          ? count - pos + 1
          : (count === 1 ? 1 : ((pos - 1 + count / 2) % count) + 1);
        loserTo = { matchId: `L${lr}-${targetPos}`, slot: 1 };
      }

      template.push({
        matchId: `W${r}-${pos}`,
        bracket: 'winners',
        round: r,
        position: pos,
        winnerTo,
        loserTo,
        initialSlots: r === 1 ? [order[2 * (pos - 1)] - 1, order[2 * (pos - 1) + 1] - 1] : null,
        isReset: false,
      });
    }
  }

  for (let lr = 1; lr <= losersRounds; lr += 1) {
    const count = size / (2 ** (Math.floor((lr + 1) / 2) + 1));
    for (let pos = 1; pos <= count; pos += 1) {
      let winnerTo;
      if (lr === losersRounds) {
        winnerTo = { matchId: 'GF-1', slot: 2 };
      } else if (lr % 2 === 1) {
        winnerTo = { matchId: `L${lr + 1}-${pos}`, slot: 2 };
      } else {
        winnerTo = { matchId: `L${lr + 1}-${Math.ceil(pos / 2)}`, slot: pos % 2 === 1 ? 1 : 2 };
      }

      template.push({
        matchId: `L${lr}-${pos}`,
        bracket: 'losers',
        round: lr,
        position: pos,
        winnerTo,
        loserTo: null,
        initialSlots: null,
        isReset: false,
      });
    }
  }

  template.push(
    {
      matchId: 'GF-1',
      bracket: 'finals',
      round: 1,
      position: 1,
      winnerTo: null,
      loserTo: null,
      initialSlots: null,
      isReset: false,
    },
    {
      matchId: 'GF-2',
      bracket: 'finals',
      round: 2,
      position: 1,
      winnerTo: null,
      loserTo: null,
      initialSlots: null,
      isReset: true,
    },
  );

  return template;
}

function readSavedOutcome(saved, s1, s2) {
  if (!saved) return { winnerId: null, p1Pick: null, p2Pick: null };
  const isSamePair = saved.player1Id === s1 && saved.player2Id === s2;
  const isSwappedPair = saved.player1Id === s2 && saved.player2Id === s1;
  if (!isSamePair && !isSwappedPair) return { winnerId: null, p1Pick: null, p2Pick: null };

  const validPlayer = id => id === s1 || id === s2;
  const winnerId = validPlayer(saved.winnerId) ? saved.winnerId : null;
  if (winnerId) return { winnerId, p1Pick: null, p2Pick: null };

  const rawP1 = isSamePair ? saved.p1Pick : saved.p2Pick;
  const rawP2 = isSamePair ? saved.p2Pick : saved.p1Pick;
  return {
    winnerId: null,
    p1Pick: validPlayer(rawP1) ? rawP1 : null,
    p2Pick: validPlayer(rawP2) ? rawP2 : null,
  };
}

function resolveTwoPlayerMatch(s1, s2, saved) {
  const { winnerId: savedWinner, p1Pick, p2Pick } = readSavedOutcome(saved, s1, s2);
  if (savedWinner) {
    return { status: 'done', winnerId: savedWinner, p1Pick: null, p2Pick: null };
  }
  if (p1Pick && p2Pick && p1Pick === p2Pick) {
    return { status: 'done', winnerId: p1Pick, p1Pick: null, p2Pick: null };
  }
  if (p1Pick && p2Pick && p1Pick !== p2Pick) {
    return { status: 'disputed', winnerId: null, p1Pick, p2Pick };
  }
  return { status: 'ready', winnerId: null, p1Pick, p2Pick };
}

export function computePlacements(players, matches) {
  if (players.length < 2) return [];
  const byId = new Map(matches.map(match => [match.matchId, match]));
  const placements = [];
  const placed = new Set();

  const gf1 = byId.get('GF-1');
  const gf2 = byId.get('GF-2');
  const finalMatch = players.length === 2 ? gf1 : (gf2?.status === 'done' ? gf2 : gf2?.status === 'skipped' ? gf1 : null);
  if (finalMatch?.status === 'done' && finalMatch.winnerId) {
    const runnerUp = finalMatch.winnerId === finalMatch.player1Id ? finalMatch.player2Id : finalMatch.player1Id;
    placements.push({ userId: finalMatch.winnerId, place: 1 });
    placed.add(finalMatch.winnerId);
    if (runnerUp) {
      placements.push({ userId: runnerUp, place: 2 });
      placed.add(runnerUp);
    }
  }

  const losers = matches.filter(match => match.bracket === 'losers');
  const maxLoserRound = losers.reduce((max, match) => Math.max(max, match.round), 0);
  let realMatchesAbove = 0;

  for (let lr = maxLoserRound; lr >= 1; lr -= 1) {
    const roundMatches = losers.filter(match => match.round === lr);
    const place = 2 + realMatchesAbove + 1;
    let realInRound = 0;

    for (const match of roundMatches) {
      const isElimMatch = match.status !== 'skipped'
        && match.status !== 'bye'
        && !match._hasByeSlot;
      if (!isElimMatch) continue;
      realInRound += 1;
      if (match.status === 'done' && match.winnerId && match.player1Id && match.player2Id) {
        const loserId = match.winnerId === match.player1Id ? match.player2Id : match.player1Id;
        if (!placed.has(loserId)) {
          placements.push({ userId: loserId, place });
          placed.add(loserId);
        }
      }
    }
    realMatchesAbove += realInRound;
  }

  return placements;
}

export function recomputeBracket(players, savedByMatchId = new Map()) {
  const sorted = [...players].sort((a, b) => (a.seed ?? 0) - (b.seed ?? 0));
  const template = buildTemplate(sorted.length);
  if (!template.length) {
    return { matches: [], completed: false, championId: null, placements: [] };
  }

  const states = template.map(node => ({
    ...node,
    slot1: node.initialSlots ? (node.initialSlots[0] < sorted.length ? sorted[node.initialSlots[0]].userId : BYE) : null,
    slot2: node.initialSlots ? (node.initialSlots[1] < sorted.length ? sorted[node.initialSlots[1]].userId : BYE) : null,
    player1Id: null,
    player2Id: null,
    p1Pick: null,
    p2Pick: null,
    winnerId: null,
    status: 'waiting',
  }));
  const byId = new Map(states.map(state => [state.matchId, state]));

  const assignSlot = (target, value) => {
    if (!target) return;
    const next = byId.get(target.matchId);
    if (!next) return;
    if (target.slot === 1) next.slot1 = value;
    else next.slot2 = value;
  };

  for (let pass = 0; pass < 20; pass += 1) {
    let changed = false;

    for (const m of states) {
      if (!m.initialSlots) {
        m.slot1 = null;
        m.slot2 = null;
      }
    }

    for (const m of states) {
      if (m.isReset) continue;
      if (m._outWinner !== undefined) assignSlot(m.winnerTo, m._outWinner);
      if (m._outLoser !== undefined) assignSlot(m.loserTo, m._outLoser);
    }

    for (const m of states) {
      const prevSig = `${m.status}|${m.player1Id}|${m.player2Id}|${m.winnerId}|${m.p1Pick}|${m.p2Pick}|${m._outWinner}|${m._outLoser}`;
      const saved = savedByMatchId instanceof Map ? savedByMatchId.get(m.matchId) : savedByMatchId?.[m.matchId];

      if (m.isReset) {
        const gf1 = byId.get('GF-1');
        if (!gf1 || gf1.status !== 'done' || !gf1.winnerId) {
          m.slot1 = null;
          m.slot2 = null;
          m.player1Id = null;
          m.player2Id = null;
          m.p1Pick = null;
          m.p2Pick = null;
          m.winnerId = null;
          m.status = 'waiting';
        } else if (gf1.winnerId === gf1.player1Id) {
          m.slot1 = null;
          m.slot2 = null;
          m.player1Id = null;
          m.player2Id = null;
          m.p1Pick = null;
          m.p2Pick = null;
          m.winnerId = null;
          m.status = 'skipped';
        } else {
          m.slot1 = gf1.player1Id;
          m.slot2 = gf1.player2Id;
          m.player1Id = gf1.player1Id;
          m.player2Id = gf1.player2Id;
          const resolved = resolveTwoPlayerMatch(m.player1Id, m.player2Id, saved);
          m.status = resolved.status;
          m.winnerId = resolved.winnerId;
          m.p1Pick = resolved.p1Pick;
          m.p2Pick = resolved.p2Pick;
        }
      } else {
        const s1 = m.slot1;
        const s2 = m.slot2;
        if (s1 === BYE && s2 === BYE) {
          m.player1Id = null;
          m.player2Id = null;
          m.p1Pick = null;
          m.p2Pick = null;
          m.winnerId = null;
          m.status = 'skipped';
          m._outWinner = BYE;
          m._outLoser = BYE;
        } else if (s1 === BYE && s2 && s2 !== BYE) {
          m.player1Id = null;
          m.player2Id = s2;
          m.p1Pick = null;
          m.p2Pick = null;
          m.winnerId = s2;
          m.status = 'bye';
          m._outWinner = s2;
          m._outLoser = BYE;
        } else if (s2 === BYE && s1 && s1 !== BYE) {
          m.player1Id = s1;
          m.player2Id = null;
          m.p1Pick = null;
          m.p2Pick = null;
          m.winnerId = s1;
          m.status = 'bye';
          m._outWinner = s1;
          m._outLoser = BYE;
        } else if (s1 && s1 !== BYE && s2 && s2 !== BYE) {
          m.player1Id = s1;
          m.player2Id = s2;
          const resolved = resolveTwoPlayerMatch(s1, s2, saved);
          m.status = resolved.status;
          m.winnerId = resolved.winnerId;
          m.p1Pick = resolved.p1Pick;
          m.p2Pick = resolved.p2Pick;
          if (resolved.status === 'done') {
            m._outWinner = resolved.winnerId;
            m._outLoser = resolved.winnerId === s1 ? s2 : s1;
          } else {
            m._outWinner = undefined;
            m._outLoser = undefined;
          }
        } else {
          m.player1Id = s1 && s1 !== BYE ? s1 : null;
          m.player2Id = s2 && s2 !== BYE ? s2 : null;
          m.p1Pick = null;
          m.p2Pick = null;
          m.winnerId = null;
          m.status = 'waiting';
          m._outWinner = undefined;
          m._outLoser = undefined;
        }
      }

      const nextSig = `${m.status}|${m.player1Id}|${m.player2Id}|${m.winnerId}|${m.p1Pick}|${m.p2Pick}|${m._outWinner}|${m._outLoser}`;
      if (nextSig !== prevSig) changed = true;
    }

    if (!changed) break;
  }

  for (const m of states) {
    m._hasByeSlot = m.slot1 === BYE || m.slot2 === BYE;
  }

  const placements = computePlacements(sorted, states);
  const gf1 = byId.get('GF-1');
  const gf2 = byId.get('GF-2');
  let completed = false;
  let championId = null;

  if (sorted.length === 2) {
    if (gf1?.status === 'done' && gf1.winnerId) {
      completed = true;
      championId = gf1.winnerId;
    }
  } else if (gf2?.status === 'done' && gf2.winnerId) {
    completed = true;
    championId = gf2.winnerId;
  } else if (gf1?.status === 'done' && gf2?.status === 'skipped' && gf1.winnerId) {
    completed = true;
    championId = gf1.winnerId;
  }

  const matches = states.map(({ slot1, slot2, initialSlots, _outWinner, _outLoser, _hasByeSlot, ...rest }) => rest);
  return { matches, completed, championId, placements };
}

export function buildDoubleElimBracket(players) {
  return recomputeBracket(players, new Map());
}

export function downstreamMatchIds(matches, startMatchId) {
  const byId = new Map(matches.map(match => [match.matchId, match]));
  const visited = new Set();
  const queue = [startMatchId];

  while (queue.length) {
    const id = queue.shift();
    const node = byId.get(id);
    if (!node) continue;
    const nextIds = [];
    if (node.winnerTo?.matchId) nextIds.push(node.winnerTo.matchId);
    if (node.loserTo?.matchId) nextIds.push(node.loserTo.matchId);
    if (id === 'GF-1' && byId.has('GF-2')) nextIds.push('GF-2');

    for (const nextId of nextIds) {
      if (nextId !== startMatchId && !visited.has(nextId)) {
        visited.add(nextId);
        queue.push(nextId);
      }
    }
  }

  return visited;
}
