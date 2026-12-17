import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDoubleElimBracket } from '../shared/bracket.js';
import {
  buildOptimisticSeedDetail,
  isInitialSeedMatch,
  reorderSeeds,
  resolveListDropTarget,
  swapSeeds,
} from '../shared/seeding.js';

test('reorderSeeds moves items across positions without mutating input', () => {
  const original = ['p1', 'p2', 'p3', 'p4'];

  assert.deepEqual(reorderSeeds(original, 3, 1), ['p1', 'p4', 'p2', 'p3']);
  assert.deepEqual(reorderSeeds(original, 0, 2), ['p2', 'p3', 'p1', 'p4']);
  assert.deepEqual(reorderSeeds(original, 0, 3), ['p2', 'p3', 'p4', 'p1']);
  assert.deepEqual(reorderSeeds(original, 3, 0), ['p4', 'p1', 'p2', 'p3']);

  assert.equal(reorderSeeds(original, 2, 2), null);
  assert.equal(reorderSeeds(original, -1, 1), null);
  assert.equal(reorderSeeds(original, 0, 4), null);
  assert.equal(reorderSeeds(null, 0, 1), null);
  assert.deepEqual(original, ['p1', 'p2', 'p3', 'p4']);
});

test('swapSeeds swaps two players without mutating input', () => {
  const original = ['p1', 'p2', 'p3', 'p4'];

  assert.deepEqual(swapSeeds(original, 'p1', 'p4'), ['p4', 'p2', 'p3', 'p1']);
  assert.deepEqual(swapSeeds(original, 'p3', 'p2'), ['p1', 'p3', 'p2', 'p4']);

  assert.equal(swapSeeds(original, 'p2', 'p2'), null);
  assert.equal(swapSeeds(original, 'p1', 'missing'), null);
  assert.equal(swapSeeds(original, 'missing', 'p1'), null);
  assert.equal(swapSeeds(null, 'p1', 'p2'), null);
  assert.deepEqual(original, ['p1', 'p2', 'p3', 'p4']);
});

test('resolveListDropTarget computes insertion slots, indicators, and no-op zones', () => {
  const rects = [
    { top: 0, bottom: 40 },
    { top: 40, bottom: 80 },
    { top: 80, bottom: 120 },
    { top: 120, bottom: 160 },
  ];

  // Dragging row 1 (40..80, mid 60)
  assert.deepEqual(resolveListDropTarget(rects, 10, 1), { targetIndex: 0, indicatorIndex: 0, edge: 'before' });
  assert.deepEqual(resolveListDropTarget(rects, 35, 1), { targetIndex: 1, indicatorIndex: null, edge: null });
  assert.deepEqual(resolveListDropTarget(rects, 75, 1), { targetIndex: 1, indicatorIndex: null, edge: null });
  assert.deepEqual(resolveListDropTarget(rects, 110, 1), { targetIndex: 2, indicatorIndex: 3, edge: 'before' });
  assert.deepEqual(resolveListDropTarget(rects, 150, 1), { targetIndex: 3, indicatorIndex: 3, edge: 'after' });

  // Dragging row 3 up above row 2
  assert.deepEqual(resolveListDropTarget(rects, 55, 3), { targetIndex: 1, indicatorIndex: 1, edge: 'before' });

  // Single-item list returns no-op
  assert.deepEqual(resolveListDropTarget([{ top: 0, bottom: 40 }], 5, 0), {
    targetIndex: 0,
    indicatorIndex: null,
    edge: null,
  });
});

test('isInitialSeedMatch identifies Round 1 seeded slots across player counts', () => {
  assert.equal(isInitialSeedMatch({ matchId: 'GF-1', bracket: 'finals', round: 1 }, 2), true);
  assert.equal(isInitialSeedMatch({ matchId: 'GF-2', bracket: 'finals', round: 2 }, 2), false);

  for (const n of [3, 4, 5, 8]) {
    assert.equal(isInitialSeedMatch({ matchId: 'W1-1', bracket: 'winners', round: 1 }, n), true);
    assert.equal(isInitialSeedMatch({ matchId: 'W2-1', bracket: 'winners', round: 2 }, n), false);
    assert.equal(isInitialSeedMatch({ matchId: 'L1-1', bracket: 'losers', round: 1 }, n), false);
    assert.equal(isInitialSeedMatch({ matchId: 'GF-1', bracket: 'finals', round: 1 }, n), false);
    assert.equal(isInitialSeedMatch({ matchId: 'GF-2', bracket: 'finals', round: 2 }, n), false);
  }

  assert.equal(isInitialSeedMatch(null, 4), false);
  assert.equal(isInitialSeedMatch({ matchId: 'GF-1', bracket: 'finals', round: 1 }, 1), false);
});

test('buildOptimisticSeedDetail renumbers seeds, updates me.seed, and shifts preview bracket & BYE', () => {
  const players = [
    { userId: 'p1', name: 'P1', seed: 1, hasDeck: false },
    { userId: 'p2', name: 'P2', seed: 2, hasDeck: false },
    { userId: 'p3', name: 'P3', seed: 3, hasDeck: false },
  ];
  const initialBracket = buildDoubleElimBracket(players.map(p => ({ userId: p.userId, seed: p.seed })));
  const openDetail = {
    event: { id: 'evt1', status: 'open' },
    players,
    me: { userId: 'p3', seed: 3 },
    matches: initialBracket.matches.map(m => ({ ...m, isPreview: true })),
    placements: initialBracket.placements,
    championId: initialBracket.championId,
  };

  assert.equal(openDetail.matches.find(m => m.matchId === 'W1-1').winnerId, 'p1');

  const updated = buildOptimisticSeedDetail(openDetail, ['p3', 'p1', 'p2']);
  assert.deepEqual(updated.players.map(p => [p.userId, p.seed]), [['p3', 1], ['p1', 2], ['p2', 3]]);
  assert.equal(updated.me.seed, 1);

  const w1_1 = updated.matches.find(m => m.matchId === 'W1-1');
  const w1_2 = updated.matches.find(m => m.matchId === 'W1-2');
  assert.equal(w1_1.isPreview, true);
  assert.equal(w1_1.status, 'bye');
  assert.equal(w1_1.player1Id, 'p3');
  assert.equal(w1_1.winnerId, 'p3');
  assert.equal(w1_2.player1Id, 'p1');
  assert.equal(w1_2.player2Id, 'p2');

  // Rejects mismatched, duplicate, unknown, or non-open inputs
  assert.equal(buildOptimisticSeedDetail(openDetail, ['p3', 'p1']), null);
  assert.equal(buildOptimisticSeedDetail(openDetail, ['p3', 'p3', 'p2']), null);
  assert.equal(buildOptimisticSeedDetail(openDetail, ['p3', 'p1', 'unknown']), null);
  assert.equal(buildOptimisticSeedDetail({ ...openDetail, event: { id: 'evt1', status: 'live' } }, ['p3', 'p1', 'p2']), null);
});
