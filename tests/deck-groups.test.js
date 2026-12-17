import test from 'node:test';
import assert from 'node:assert/strict';
import { groupDeckEntries } from '../shared/deck-groups.js';

const entries = [
  { name: 'Sigma Falls', group: 'Brain', type: 'Scheme', cost: { Brain: 4 }, count: 2 },
  { name: 'Altar Familiar', group: 'Blood', type: 'Creation', cost: { Blood: 2 }, count: 3 },
  { name: 'Twin Chimera', group: 'Multi', type: 'Creation?', cost: { Blood: 1, Heart: 1 }, count: 2 },
  { name: 'Ambush', group: 'Heart', type: 'Scheme', cost: { Heart: 1 }, count: 3 },
  { name: 'Box of Limbs', group: 'Blood', type: 'Creation', cost: { Blood: 5 }, count: 1 },
];

test('groupDeckEntries preserves insertion order in added mode and handles empty input', () => {
  assert.deepEqual(groupDeckEntries([], 'type'), []);
  const added = groupDeckEntries(entries, 'added');
  assert.equal(added.length, 1);
  assert.equal(added[0].label, null);
  assert.equal(added[0].count, 11);
  assert.deepEqual(added[0].cards.map(c => c.name), entries.map(c => c.name));
});

test('groupDeckEntries groups by type with Creations before Schemes sorted by cost then name', () => {
  const groups = groupDeckEntries(entries, 'type');
  assert.deepEqual(groups.map(g => [g.label, g.count]), [
    ['Creations', 6],
    ['Schemes', 5],
  ]);
  assert.deepEqual(groups[0].cards.map(c => c.name), ['Altar Familiar', 'Twin Chimera', 'Box of Limbs']);
  assert.deepEqual(groups[1].cards.map(c => c.name), ['Ambush', 'Sigma Falls']);
});

test('groupDeckEntries groups by total cost ascending', () => {
  const groups = groupDeckEntries(entries, 'cost');
  assert.deepEqual(groups.map(g => [g.label, g.count]), [
    ['Cost 1', 3],
    ['Cost 2', 5],
    ['Cost 4', 2],
    ['Cost 5', 1],
  ]);
  assert.deepEqual(groups[1].cards.map(c => c.name), ['Altar Familiar', 'Twin Chimera']);
});

test('groupDeckEntries groups by organ in canonical MAIN_GROUPS order with token icons', () => {
  const groups = groupDeckEntries(entries, 'organ');
  assert.deepEqual(groups.map(g => [g.label, g.icon, g.count]), [
    ['Blood', '/tokens/blood.png', 4],
    ['Heart', '/tokens/heart.png', 3],
    ['Brain', '/tokens/brain.png', 2],
    ['Multi', null, 2],
  ]);
  assert.deepEqual(groups[0].cards.map(c => c.name), ['Altar Familiar', 'Box of Limbs']);
});
