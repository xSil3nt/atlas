import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandSession, expandDeckSection, hypergeometricAtLeast, shuffleCards } from '../shared/hand-sim.js';

test('hypergeometricAtLeast computes exact probabilities and boundary cases', () => {
  // 3 copies in a 40-card deck, 5-card opening hand
  const expected = 1 - (37 / 40) * (36 / 39) * (35 / 38) * (34 / 37) * (33 / 36);
  assert.ok(Math.abs(hypergeometricAtLeast(40, 3, 5, 1) - expected) < 1e-12);

  // At least 2 copies of 4 in 10 with 3 draws: P(X=2)+P(X=3) = (C(4,2)*C(6,1) + C(4,3)*C(6,0)) / C(10,3) = (36+4)/120 = 1/3
  assert.ok(Math.abs(hypergeometricAtLeast(10, 4, 3, 2) - (1 / 3)) < 1e-12);

  assert.equal(hypergeometricAtLeast(40, 0, 5, 1), 0);
  assert.equal(hypergeometricAtLeast(40, 3, 0, 1), 0);
  assert.equal(hypergeometricAtLeast(40, 3, 5, 0), 1);
  assert.equal(hypergeometricAtLeast(10, 3, 8, 1), 1);
  assert.equal(hypergeometricAtLeast(10, 2, 10, 3), 0);
  assert.equal(hypergeometricAtLeast(10, 3, 10, 3), 1);
});

test('expandDeckSection creates unique deterministic instances and shuffleCards preserves multiset', () => {
  const expanded = expandDeckSection({ 'Blood/B.png': 2, 'Blood/A.png': 3 });
  assert.equal(expanded.length, 5);
  assert.deepEqual(expanded.map(x => x.instanceId), [
    'Blood/A.png#0',
    'Blood/A.png#1',
    'Blood/A.png#2',
    'Blood/B.png#0',
    'Blood/B.png#1',
  ]);
  const shuffled = shuffleCards(expanded);
  assert.equal(shuffled.length, 5);
  assert.deepEqual(shuffled.map(x => x.instanceId).sort(), expanded.map(x => x.instanceId).sort());
});

test('createHandSession deals opening hands, preserves exact cards on mulligans, advances turns, and computes live odds', () => {
  const main = {
    'Blood/A.png': 3,
    'Heart/B.png': 3,
    'Soul/C.png': 2,
    'Eye/D.png': 2,
  };
  const resource = {
    'Resource/Common/Heart.png': 4,
    'Resource/Common/Blood.png': 2,
  };

  let seed = 0.25;
  const rng = () => {
    seed = (seed * 9301 + 49297) % 233280;
    return seed / 233280;
  };

  const session = createHandSession({ main, resource, random: rng });
  let state = session.getState();
  assert.equal(state.turn, 1);
  assert.equal(state.mulligans, 0);
  assert.equal(state.mainHand.length, 5);
  assert.equal(state.mainRemaining, 5);
  assert.equal(state.resourceDrawn.length, 1);
  assert.equal(state.resourceRemaining, 5);

  // Selective mulligan of 2 cards preserves hand size and increments mulligan counter
  const toReplace = state.mainHand.slice(0, 2).map(c => c.instanceId);
  state = session.mulliganSelected(toReplace);
  assert.equal(state.mulligans, 1);
  assert.equal(state.mainHand.length, 5);
  assert.equal(state.mainRemaining, 5);

  // Next turn draws 1 from each deck
  state = session.nextTurn();
  assert.equal(state.turn, 2);
  assert.equal(state.mainHand.length, 6);
  assert.equal(state.mainRemaining, 4);
  assert.equal(state.resourceDrawn.length, 2);
  assert.equal(state.resourceRemaining, 4);
  assert.equal(state.mainHand.at(-1).drawnTurn, 2);

  // Live odds reflect remaining copies / remaining deck
  const odds = session.getDrawOdds('main');
  const sumNext = odds.reduce((sum, item) => sum + item.nextDrawChance, 0);
  assert.ok(Math.abs(sumNext - 1) < 1e-12);
  const aOdds = odds.find(item => item.path === 'Blood/A.png');
  assert.equal(aOdds.totalCopies, 3);
  assert.ok(Math.abs(aOdds.openingChance - hypergeometricAtLeast(10, 3, 5, 1)) < 1e-12);

  assert.deepEqual(session.mulliganAll(), state);
  assert.deepEqual(session.mulliganSelected(toReplace), state);
  const [res] = session.getDrawOdds('resource');
  assert.ok(Math.abs(res.openingChance - res.totalCopies / 6) < 1e-12);
  assert.equal(res.byTurn3Chance, hypergeometricAtLeast(6, res.totalCopies, 3));

  // Drawing past deck exhaustion stops gracefully without errors
  session.drawMain(20);
  session.drawResource(20);
  state = session.getState();
  assert.equal(state.mainHand.length, 10);
  assert.equal(state.mainRemaining, 0);
  assert.equal(state.resourceDrawn.length, 6);
  assert.equal(state.resourceRemaining, 0);

  const emptyOdds = session.getDrawOdds('main');
  assert.ok(emptyOdds.every(item => item.nextDrawChance === 0));
});

test('only the opening hand can be mulliganed, before manual draws', () => {
  const session = createHandSession({ main: { A: 10 }, resource: { B: 4 } });
  const initial = session.getState();
  assert.equal(initial.canMulligan, true);
  const swapped = session.mulliganAll();
  assert.deepEqual(swapped.resourceDrawn, initial.resourceDrawn);
  assert.equal(swapped.mainHand.length, 5);
  assert.equal(swapped.canMulligan, false);
  assert.deepEqual(session.mulliganAll(), swapped);
  for (const draw of [session.drawMain, session.drawResource]) {
    assert.equal(session.newHand().canMulligan, true);
    draw();
    const after = session.getState();
    assert.equal(after.turn, 1);
    assert.equal(after.canMulligan, false);
    assert.deepEqual(session.mulliganAll(), after);
  }
});
