/** Collapse automatic advances without changing the stored match graph. */
export function bracketLayout(matches) {
  const inputs = new Map(matches.map(m => [m.matchId, [null, null]]));
  const send = (target, source) => {
    if (target) inputs.get(target.matchId)[target.slot - 1] = source;
  };
  const upper = [], lower = [], finals = [];
  for (const m of matches) {
    const sources = inputs.get(m.matchId);
    if (m.bracket === 'finals') {
      if (m.status !== 'skipped') finals.push(m);
      continue;
    }
    // Templates are ordered winners first, then losers, in round order.
    if (m.bracket === 'losers' && !sources.every(Boolean)) {
      send(m.winnerTo, sources.find(Boolean));
      continue;
    }
    if (m.status === 'bye' || m.status === 'skipped') continue;
    (m.bracket === 'winners' ? upper : lower).push(m);
    send(m.winnerTo, { id: m.matchId, winner: true });
    send(m.loserTo, { id: m.matchId, winner: false });
  }

  function columns(list, losers) {
    const rounds = [...new Set(list.map(m => m.round))];
    return rounds.map((round, i) => ({
      title: losers ? `Losers Round ${i + 1}` : i === rounds.length - 1 ? 'Semifinals' : `Round ${i + 1}`,
      matches: list.filter(m => m.round === round),
    }));
  }
  const top = columns(upper, false);
  if (finals.length) top.push({ title: 'Finals', matches: finals });
  const bottom = columns(lower, true);
  const order = m => m.bracket === 'winners' ? 2 * m.round - 2 : m.round + 0.5;
  const ordered = [...upper, ...lower].sort((a, b) => order(a) - order(b) ||
    (a.bracket === 'losers' && (a.round === 2 || a.round === 3)
      ? b.position - a.position : a.position - b.position));
  const numbers = new Map([...ordered, ...finals].map((m, i) => [m.matchId, i + 1]));
  return { top, bottom, numbers, inputs };
}
