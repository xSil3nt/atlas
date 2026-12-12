import test from 'node:test';
import assert from 'node:assert/strict';
import { pairRound, standings } from '../shared/swiss.js';

const players = (...ids) => ids.map((id, index) => ({ id, seed: index + 1 }));

test('standings score wins, draws, and bye wins from stored outcomes', () => {
  const rows = standings(players('a', 'b', 'c'), [
    { player1Id: 'a', player2Id: 'b', winnerId: 'a' },
    { player1Id: 'b', player2Id: 'c', result: 'draw' },
    { player1Id: 'c', player2Id: null, winnerId: 'c', result: 'bye' },
  ]);
  assert.deepEqual(rows.map(({ id, matchPoints, byes }) => [id, matchPoints, byes]), [
    ['c', 4, 1], ['a', 3, 0], ['b', 1, 0],
  ]);
});

test('custom scoring, opponent match-win percentage and zero-match provisional values', () => {
  const rows = standings(players('a', 'b', 'c', 'd'), [
    { player1Id: 'a', player2Id: 'b', winnerId: 'a' },
    { player1Id: 'b', player2Id: 'c', result: 'draw' },
  ], { scoring: { win: 5, draw: 2, loss: 0 } });
  const byId = Object.fromEntries(rows.map(row => [row.id, row]));
  assert.equal(byId.a.matchPoints, 5);
  assert.equal(byId.b.matchPoints, 2);
  assert.equal(byId.a.omw, 0.2); // B has 2 of 10 possible points.
  assert.equal(byId.d.omw, 0);
});

test('uses stable seed then id for tied standings', () => {
  assert.deepEqual(standings([{ id: 'z', seed: 2 }, { id: 'b', seed: 1 }, { id: 'a', seed: 1 }], [])
    .map(row => row.id), ['a', 'b', 'z']);
});

test('pairs near scores deterministically and avoids a rematch when possible', () => {
  const entrants = players('a', 'b', 'c', 'd');
  const history = [
    { player1Id: 'a', player2Id: 'b', winnerId: 'a' },
    { player1Id: 'c', player2Id: 'd', winnerId: 'c' },
  ];
  const first = pairRound(entrants, history, { round: 2, seed: 13 });
  assert.equal(first.conflict, false);
  assert.deepEqual(first.pairs, [
    { player1Id: 'a', player2Id: 'c' },
    { player1Id: 'b', player2Id: 'd' },
  ]);
  assert.deepEqual(pairRound(entrants, history, { round: 2, seed: 13 }), first);
});

test('uses the pairing seed as a deterministic fallback when players have no assigned seeds', () => {
  const entrants = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id }));
  const first = pairRound(entrants, [], { round: 1, seed: 13 });
  assert.deepEqual(pairRound(entrants, [], { round: 1, seed: 13 }), first);
  assert.notDeepEqual(pairRound(entrants, [], { round: 1, seed: 14 }).pairs, first.pairs);
});

test('assigned player seeds take precedence over the pairing seed', () => {
  const entrants = players('a', 'b', 'c', 'd');
  const first = pairRound(entrants, [], { round: 1, seed: 13 });
  assert.deepEqual(pairRound(entrants, [], { round: 1, seed: 14 }).pairs, first.pairs);
});

test('pairing accepts custom scoring when ranking players by score', () => {
  const entrants = players('a', 'b', 'c', 'd');
  const history = [
    { player1Id: 'a', player2Id: 'b', winnerId: 'a' },
    { player1Id: 'c', player2Id: 'd', result: 'draw' },
  ];
  const standard = pairRound(entrants, history, { round: 2 });
  const custom = pairRound(entrants, history, { round: 2, scoring: { win: 3, draw: 3, loss: 0 } });
  assert.notDeepEqual(custom.pairs, standard.pairs);
});

test('gives the lowest eligible player with fewest byes the bye', () => {
  const entrants = players('a', 'b', 'c');
  const history = [
    { player1Id: 'a', player2Id: 'c', winnerId: 'a' },
    { player1Id: 'b', player2Id: null, winnerId: 'b', result: 'bye' },
  ];
  const round = pairRound(entrants, history, { round: 2 });
  assert.equal(round.pairs.at(-1).player1Id, 'c');
  assert.equal(round.pairs.at(-1).bye, true);
});

test('returns an explicit conflict when rematches are unavoidable', () => {
  const entrants = players('a', 'b', 'c', 'd');
  const history = [
    { player1Id: 'a', player2Id: 'b', winnerId: 'a' },
    { player1Id: 'c', player2Id: 'd', winnerId: 'c' },
    { player1Id: 'a', player2Id: 'c', winnerId: 'a' },
    { player1Id: 'b', player2Id: 'd', winnerId: 'b' },
    { player1Id: 'a', player2Id: 'd', winnerId: 'a' },
    { player1Id: 'b', player2Id: 'c', winnerId: 'b' },
  ];
  const round = pairRound(entrants, history, { round: 4 });
  assert.equal(round.conflict, true);
  assert.equal(round.rematches.length, 2);
  assert.equal(round.searchComplete, true);
});

test('bounds pairing search and reports whether the optimum search completed', () => {
  const round = pairRound(players('a', 'b', 'c', 'd', 'e', 'f'), [], { round: 1, nodeLimit: 1 });
  assert.equal(round.conflict, true);
  assert.equal(round.searchComplete, false);
});

test('rejects invalid settings', () => {
  assert.throws(() => standings([], [], { scoring: { win: 0, draw: 2, loss: 0 } }), /Scoring/);
  assert.throws(() => pairRound([], [], { round: 0 }), /round/);
});
