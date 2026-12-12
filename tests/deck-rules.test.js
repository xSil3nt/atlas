import test from 'node:test';
import assert from 'node:assert/strict';
import { deckCopyLimit, deckSizes, normalizeDeckSection, validateTournamentDeck } from '../shared/deck-rules.js';

const catalog = {
  decks: { blood: [{ path: 'Blood/a.png' }, { path: 'Blood/b.png' }] },
  resources: [
    { path: 'Corpse/peculiar.png', resourceType: 'peculiar' },
    { path: 'Corpse/common.png', resourceType: 'common' },
  ],
};
const repeat = (path, count) => [[path, count]];

test('shared rules preserve current builder sizes and copy limits', () => {
  assert.deepEqual(deckSizes('normal'), { main: 40, resource: 20 });
  assert.deepEqual(deckSizes('pack'), { main: 25, resource: 10 });
  assert.deepEqual(deckSizes('anarchy'), { main: 40, resource: 20 });
  assert.equal(deckCopyLimit('normal', 'main'), 3);
  assert.equal(deckCopyLimit('normal', 'resource', { resourceType: 'peculiar' }), 3);
  assert.equal(deckCopyLimit('normal', 'resource', { resourceType: 'common' }), 20);
  assert.equal(deckCopyLimit('pack', 'main'), 25);
  assert.equal(deckCopyLimit('anarchy', 'main'), 40);
});

test('normalized path pairs are sorted and duplicate normalized keys are rejected', () => {
  const result = normalizeDeckSection('main', [['B\\b.png', 2], ['A/a.png', 1], ['B/b.png', 3]]);
  assert.deepEqual(result.pairs, [['A/a.png', 1], ['B/b.png', 2]]);
  assert.equal(result.errors[0].code, 'duplicate_path');
});

test('event submission checks exact sizes, sections, catalogue paths, copies and ownership without trimming', () => {
  const result = validateTournamentDeck({
    mode: 'normal',
    main: [['Blood/a.png', 4], ['Corpse/common.png', 1], ['Missing.png', 35]],
    resource: [['Corpse/peculiar.png', 21]],
    catalog,
  });
  assert.equal(result.valid, false);
  assert.deepEqual(result.deck.main, { 'Blood/a.png': 4, 'Corpse/common.png': 1, 'Missing.png': 35 });
  assert.ok(result.errors.some(error => error.code === 'wrong_section' && error.path === 'Corpse/common.png'));
  assert.ok(result.errors.some(error => error.code === 'unknown_path'));
  assert.ok(result.errors.some(error => error.code === 'copy_limit' && error.path === 'Blood/a.png'));
  assert.ok(result.errors.some(error => error.code === 'wrong_size'));
});

test('Limited requires owned main and Peculiar copies but not Common Corpses', () => {
  const result = validateTournamentDeck({
    mode: 'pack',
    main: [...repeat('Blood/a.png', 25)],
    resource: [['Corpse/peculiar.png', 1], ['Corpse/common.png', 9]],
    catalog,
    inventory: { 'Blood/a.png': 24 },
  });
  assert.ok(result.errors.some(error => error.code === 'ownership_limit' && error.path === 'Blood/a.png'));
  assert.ok(!result.errors.some(error => error.path === 'Corpse/common.png' && error.code === 'ownership_limit'));
});

test('Anarchy enforces section membership and deck size but has no per-card copy limit', () => {
  const result = validateTournamentDeck({
    mode: 'anarchy', main: [['Corpse/common.png', 40]],
    resource: [['Blood/a.png', 20]], catalog,
  });
  assert.equal(result.valid, false); // resource card belongs in the other section
  assert.ok(result.errors.some(error => error.code === 'wrong_section'));
  assert.ok(!result.errors.some(error => error.code === 'copy_limit'));
});
