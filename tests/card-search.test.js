import test from 'node:test';
import assert from 'node:assert/strict';
import { compileCardSearch, totalCardCost } from '../shared/card-search.js';

const cards = [
  {
    name: 'Altar Familiar',
    deck: 'main',
    group: 'Blood',
    type: 'Creation',
    rarity: 'Common',
    resources: ['Blood'],
    cost: { Blood: 2 },
    might: 0,
    vigor: 1,
    abilityText: 'Regenerator',
    path: 'Blood/Altar Familiar.png',
  },
  {
    name: 'Crimson Chimera',
    deck: 'main',
    group: 'Multi',
    type: 'Creation',
    rarity: 'Peculiar',
    resources: ['Blood', 'Heart'],
    cost: { Blood: 2, Heart: 2 },
    might: 5,
    vigor: 4,
    abilityText: 'Trample',
    path: 'Multi/Crimson Chimera.png',
  },
  {
    name: 'Cursed Shade',
    deck: 'main',
    group: 'Soul',
    type: 'Creation',
    rarity: 'Exceptional',
    resources: ['Soul'],
    cost: { Soul: 3 },
    might: -1,
    vigor: 2,
    abilityText: '',
    path: 'Soul/Cursed Shade.png',
  },
  {
    name: 'Cadaver Study',
    deck: 'main',
    group: 'Blood',
    type: 'Scheme',
    rarity: 'Common',
    resources: ['Blood'],
    cost: { Blood: 2 },
    might: null,
    vigor: null,
    abilityText: 'Draw two cards.',
    path: 'Blood/Cadaver Study.png',
  },
  {
    name: 'Animal Carcass',
    deck: 'corpse',
    group: 'Resource',
    type: 'Common Corpse',
    rarity: 'Common',
    resources: ['Heart'],
    cost: {},
    might: null,
    vigor: null,
    abilityText: '',
    path: 'Resource/Common/Animal Carcass.png',
  },
  {
    name: 'Fuel for the Tide',
    deck: 'corpse',
    group: 'Resource',
    type: 'Peculiar Corpse',
    rarity: 'Peculiar',
    resources: ['Eye', 'Heart'],
    cost: {},
    might: null,
    vigor: null,
    abilityText: '',
    path: 'Resource/Peculiar/Fuel for the Tide.png',
  },
];

const pick = (query, context) => {
  const pred = compileCardSearch(query, context);
  assert.ok(pred, `Expected predicate for query: ${query}`);
  return cards.filter(pred).map(c => c.name);
};

test('supports total cost, might, and vigor numeric filters including negative stats', () => {
  assert.equal(totalCardCost(cards[1]), 4);
  assert.deepEqual(pick('cost>=3'), ['Crimson Chimera', 'Cursed Shade']);
  assert.deepEqual(pick('c<=2'), ['Altar Familiar', 'Cadaver Study', 'Animal Carcass', 'Fuel for the Tide']);
  assert.deepEqual(pick('might>=5'), ['Crimson Chimera']);
  // Schemes and corpses have null stats and must not match numeric might/vigor queries
  assert.deepEqual(pick('m<=0'), ['Altar Familiar', 'Cursed Shade']);
  assert.deepEqual(pick('might<0'), ['Cursed Shade']);
  assert.deepEqual(pick('m=-1'), ['Cursed Shade']);
  assert.deepEqual(pick('vigor>=2'), ['Crimson Chimera', 'Cursed Shade']);
  assert.deepEqual(pick('v=1'), ['Altar Familiar']);
});

test('supports is:multi, is:peculiar, is:common, and is:corpse flags', () => {
  assert.deepEqual(pick('is:multi'), ['Crimson Chimera', 'Fuel for the Tide']);
  assert.deepEqual(pick('is:peculiar'), ['Crimson Chimera', 'Fuel for the Tide']);
  assert.deepEqual(pick('is:common'), ['Altar Familiar', 'Cadaver Study', 'Animal Carcass']);
  assert.deepEqual(pick('is:corpse'), ['Animal Carcass', 'Fuel for the Tide']);
  assert.deepEqual(pick('is:corpse is:peculiar'), ['Fuel for the Tide']);
});

test('supports in:deck, -in:deck, and compound expressions', () => {
  const inDeckSet = new Set(['Blood/Altar Familiar.png', 'Resource/Common/Animal Carcass.png']);
  const ctx = { isInDeck: card => inDeckSet.has(card.path) };

  assert.deepEqual(pick('in:deck', ctx), ['Altar Familiar', 'Animal Carcass']);
  assert.deepEqual(pick('-in:deck cost=2', ctx), ['Cadaver Study']);
  assert.deepEqual(pick('(is:multi OR m<0) AND vigor>=2'), ['Crimson Chimera', 'Cursed Shade']);
});
