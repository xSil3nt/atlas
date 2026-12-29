import { bracketLayout } from '../shared/bracket-layout.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDoubleElimBracket,
  downstreamMatchIds,
  recomputeBracket,
  seedOrder,
} from '../shared/bracket.js';

function makePlayers(count) {
  return Array.from({ length: count }, (_, idx) => ({
    userId: `p${idx + 1}`,
    seed: idx + 1,
  }));
}

function simulateTournament(count, pickWinner) {
  const players = makePlayers(count);
  const saved = new Map();
  let state = buildDoubleElimBracket(players);
  for (const m of state.matches) saved.set(m.matchId, { ...m });

  let guard = 0;
  while (!state.completed) {
    guard += 1;
    assert.ok(guard <= 200, `Simulation exceeded guard for N=${count}`);
    const ready = state.matches.filter(m => m.status === 'ready');
    assert.ok(ready.length > 0, `Bracket stalled before completion for N=${count}`);
    for (const match of ready) {
      const winnerId = pickWinner(match);
      saved.set(match.matchId, {
        ...saved.get(match.matchId),
        player1Id: match.player1Id,
        player2Id: match.player2Id,
        winnerId,
      });
    }
    state = recomputeBracket(players, saved);
    for (const m of state.matches) {
      const prev = saved.get(m.matchId);
      saved.set(m.matchId, { ...m, winnerId: prev?.winnerId ?? m.winnerId });
    }
  }

  return { state, saved };
}

test('seedOrder generates standard tournament seeding for sizes 2..32', () => {
  assert.deepEqual(seedOrder(2), [1, 2]);
  assert.deepEqual(seedOrder(4), [1, 4, 2, 3]);
  assert.deepEqual(seedOrder(8), [1, 8, 4, 5, 2, 7, 3, 6]);
  assert.equal(seedOrder(16).length, 16);
  assert.equal(new Set(seedOrder(16)).size, 16);
  assert.equal(seedOrder(32).length, 32);
  assert.equal(new Set(seedOrder(32)).size, 32);
});

test('Double Elimination simulates cleanly with valid placements for all N in [2..16, 32]', () => {
  const counts = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 16, 32];
  for (const count of counts) {
    // Run both upper-seed dominance (no reset) and lower-bracket upsets (triggers GF-2 reset).
    for (const mode of ['chalk', 'upset']) {
      const { state } = simulateTournament(count, match => (
        mode === 'chalk' ? match.player1Id : match.player2Id
      ));
      assert.equal(state.completed, true, `N=${count} (${mode}) must complete`);
      assert.ok(state.championId, `N=${count} (${mode}) must have champion`);
      assert.equal(state.placements.length, count, `N=${count} (${mode}) must place every player`);
      assert.equal(new Set(state.placements.map(p => p.userId)).size, count);
      assert.equal(state.placements[0].place, 1);
      assert.equal(state.placements[0].userId, state.championId);
      assert.equal(state.placements[1].place, 2);

      // Verify losses invariant for N >= 3: everyone except champion lost 2 real matches; champion lost <= 1.
      if (count >= 3) {
        const losses = new Map(makePlayers(count).map(p => [p.userId, 0]));
        for (const match of state.matches) {
          if (match.status === 'done') {
            const loser = match.winnerId === match.player1Id ? match.player2Id : match.player1Id;
            losses.set(loser, losses.get(loser) + 1);
          }
        }
        for (const [userId, lossCount] of losses) {
          if (userId === state.championId) {
            assert.ok(lossCount <= 1, `Champion ${userId} in N=${count} (${mode}) had ${lossCount} losses`);
          } else {
            assert.equal(lossCount, 2, `Player ${userId} in N=${count} (${mode}) had ${lossCount} losses`);
          }
        }
      }
    }
  }
});

test('N=5 double-bye propagates cleanly through L1-2 skipped and L2-2 bye', () => {
  const players = makePlayers(5);
  const saved = new Map();
  let state = buildDoubleElimBracket(players);

  const l1_2 = state.matches.find(m => m.matchId === 'L1-2');
  assert.equal(l1_2.status, 'skipped');
  assert.equal(state.matches.find(m => m.matchId === 'W1-1').status, 'bye');
  assert.equal(state.matches.find(m => m.matchId === 'W1-3').status, 'bye');
  assert.equal(state.matches.find(m => m.matchId === 'W1-4').status, 'bye');
  assert.equal(state.matches.find(m => m.matchId === 'W1-2').status, 'ready');

  // Play W1-2: p4 beats p5
  saved.set('W1-2', { player1Id: 'p4', player2Id: 'p5', winnerId: 'p4' });
  state = recomputeBracket(players, saved);
  // L1-1 had BYE vs p5 -> automatic bye advancing p5 to L2-1
  assert.equal(state.matches.find(m => m.matchId === 'L1-1').status, 'bye');
  assert.equal(state.matches.find(m => m.matchId === 'L2-1').player2Id, 'p5');

  // Play W2-1: p1 beats p4 -> p4 drops to L2-2 (slot 2 is BYE from skipped L1-2) -> auto-bye to L3-1
  saved.set('W2-1', { player1Id: 'p1', player2Id: 'p4', winnerId: 'p1' });
  state = recomputeBracket(players, saved);
  assert.equal(state.matches.find(m => m.matchId === 'L2-2').status, 'bye');
  assert.equal(state.matches.find(m => m.matchId === 'L3-1').player2Id, 'p4');
});

test('Grand Finals skips GF-2 when Winners finalist wins GF-1, and opens GF-2 on bracket reset', () => {
  const players = makePlayers(4);
  const saved = new Map([
    ['W1-1', { player1Id: 'p1', player2Id: 'p4', winnerId: 'p1' }],
    ['W1-2', { player1Id: 'p2', player2Id: 'p3', winnerId: 'p2' }],
    ['W2-1', { player1Id: 'p1', player2Id: 'p2', winnerId: 'p1' }],
    ['L1-1', { player1Id: 'p4', player2Id: 'p3', winnerId: 'p3' }],
    ['L2-1', { player1Id: 'p2', player2Id: 'p3', winnerId: 'p2' }],
  ]);

  // Winners finalist (p1) wins GF-1 -> immediate finish, GF-2 skipped
  saved.set('GF-1', { player1Id: 'p1', player2Id: 'p2', winnerId: 'p1' });
  let state = recomputeBracket(players, saved);
  assert.equal(state.completed, true);
  assert.equal(state.championId, 'p1');
  assert.equal(state.matches.find(m => m.matchId === 'GF-2').status, 'skipped');

  // Losers finalist (p2) wins GF-1 -> bracket reset, GF-2 becomes ready
  saved.set('GF-1', { player1Id: 'p1', player2Id: 'p2', winnerId: 'p2' });
  state = recomputeBracket(players, saved);
  assert.equal(state.completed, false);
  assert.equal(state.championId, null);
  const gf2 = state.matches.find(m => m.matchId === 'GF-2');
  assert.equal(gf2.status, 'ready');
  assert.equal(gf2.player1Id, 'p1');
  assert.equal(gf2.player2Id, 'p2');

  // p2 wins GF-2 -> champion is p2
  saved.set('GF-2', { player1Id: 'p1', player2Id: 'p2', winnerId: 'p2' });
  state = recomputeBracket(players, saved);
  assert.equal(state.completed, true);
  assert.equal(state.championId, 'p2');
});

test('Player picks agreement, disagreement, and downstream reset on admin edit', () => {
  const players = makePlayers(4);
  const saved = new Map([
    ['W1-1', { player1Id: 'p1', player2Id: 'p4', p1Pick: 'p1', p2Pick: 'p4' }],
    ['W1-2', { player1Id: 'p2', player2Id: 'p3', games: ['p2', 'p3'], p1Pick: 'p2', p2Pick: 'p2' }],
  ]);

  let state = recomputeBracket(players, saved);
  assert.equal(state.matches.find(m => m.matchId === 'W1-1').status, 'disputed');
  assert.equal(state.matches.find(m => m.matchId === 'W1-2').status, 'done');
  assert.equal(state.matches.find(m => m.matchId === 'W1-2').winnerId, 'p2');

  const downstream = downstreamMatchIds(state.matches, 'W1-1');
  assert.ok(downstream.has('W2-1'));
  assert.ok(downstream.has('L1-1'));
  assert.ok(downstream.has('L2-1'));
  assert.ok(downstream.has('GF-1'));
  assert.ok(downstream.has('GF-2'));
  assert.equal(downstream.has('W1-2'), false);
});

test('12-player events preserve legacy semifinal drops and use straight drops for new events', () => {
  const players = makePlayers(12);
  const routes = version => buildDoubleElimBracket(players, version).matches
    .filter(m => m.bracket === 'winners' && [2, 3].includes(m.round)).map(m => m.loserTo.matchId);
  const quarters = ['L2-4', 'L2-3', 'L2-2', 'L2-1'];
  assert.deepEqual(routes(1), [...quarters, 'L4-2', 'L4-1']);
  assert.deepEqual(routes(2), [...quarters, 'L4-1', 'L4-2']);
  const view = bracketLayout(buildDoubleElimBracket(players, 2).matches);
  assert.deepEqual(view.top.map(c => c.title), ['Round 1', 'Round 2', 'Round 3', 'Semifinals', 'Finals']);
  assert.deepEqual(view.bottom.map(c => c.title), [1, 2, 3, 4, 5].map(i => `Losers Round ${i}`));
  assert.deepEqual(view.inputs.get('L2-4').map(s => view.numbers.get(s.id)), [5, 4]);
  assert.equal(view.numbers.get('L2-4'), 9);
  assert.equal(view.numbers.get('GF-2'), 23);
});

test('bye compression preserves every playable match and its number through completion', () => {
  for (let n = 2; n <= 32; n++) {
    const players = makePlayers(n);
    const saved = new Map();
    const initial = bracketLayout(buildDoubleElimBracket(players, 2).matches).numbers;
    assert.equal(initial.size, n === 2 ? 1 : 2 * n - 1);
    for (;;) {
      const bracket = recomputeBracket(players, saved, 2);
      const view = bracketLayout(bracket.matches);
      for (const m of bracket.matches.filter(m => ['ready', 'done'].includes(m.status))) {
        assert.ok(view.numbers.has(m.matchId));
        assert.equal(view.numbers.get(m.matchId), initial.get(m.matchId));
      }
      if (bracket.completed) break;
      const match = bracket.matches.find(m => m.status === 'ready');
      assert.ok(match && !saved.has(match.matchId));
      saved.set(match.matchId, { ...match, winnerId: match.player2Id });
    }
    assert.equal(saved.size, initial.size);
  }
});
