import test from 'node:test';
import assert from 'node:assert/strict';
import { availableSortsForMode, sortCatalogCards } from '../shared/card-sort.js';

const sample = [
  { name: 'Beta Scheme', deck: 'main', group: 'Heart', type: 'Scheme', rarity: 'Common', resources: ['Heart'], cost: { Heart: 1 }, might: null, vigor: null },
  { name: 'Alpha Beast', deck: 'main', group: 'Blood', type: 'Creation', rarity: 'Ingenious', resources: ['Blood'], cost: { Blood: 4 }, might: 5, vigor: 3 },
  { name: 'Gamma Twin', deck: 'main', group: 'Multi', type: 'Creation', rarity: 'Peculiar', resources: ['Blood', 'Eye'], cost: { Blood: 1, Eye: 1 }, might: 2, vigor: 6 },
  { name: 'Delta Specter', deck: 'main', group: 'Soul', type: 'Creation', rarity: 'Exceptional', resources: ['Soul'], cost: { Soul: 3 }, might: 0, vigor: 1 },
];

test('availableSortsForMode restricts amount sort to pack mode', () => {
  assert.ok(availableSortsForMode('pack').includes('amount'));
  assert.equal(availableSortsForMode('normal').includes('amount'), false);
  assert.equal(availableSortsForMode('anarchy').includes('amount'), false);
  for (const mode of ['normal', 'pack', 'anarchy']) {
    for (const sort of ['resource', 'name', 'cost', 'type', 'rarity', 'might', 'vigor']) {
      assert.ok(availableSortsForMode(mode).includes(sort));
    }
  }
});

test('sortCatalogCards handles resource, cost, rarity, name, and owned amount without mutating input', () => {
  const before = sample.map(c => c.name);
  assert.deepEqual(
    sortCatalogCards(sample, { sort: 'resource' }).map(c => c.name),
    ['Alpha Beast', 'Beta Scheme', 'Delta Specter', 'Gamma Twin'],
  );
  assert.deepEqual(
    sortCatalogCards(sample, { sort: 'cost' }).map(c => c.name),
    ['Alpha Beast', 'Delta Specter', 'Gamma Twin', 'Beta Scheme'],
  );
  assert.deepEqual(
    sortCatalogCards(sample, { sort: 'cost', reversed: true }).map(c => c.name),
    ['Beta Scheme', 'Gamma Twin', 'Delta Specter', 'Alpha Beast'],
  );
  assert.deepEqual(
    sortCatalogCards(sample, { sort: 'rarity' }).map(c => c.name),
    ['Alpha Beast', 'Delta Specter', 'Gamma Twin', 'Beta Scheme'],
  );
  assert.deepEqual(
    sortCatalogCards(sample, { sort: 'name', reversed: true }).map(c => c.name),
    ['Gamma Twin', 'Delta Specter', 'Beta Scheme', 'Alpha Beast'],
  );
  const owned = { 'Alpha Beast': 1, 'Beta Scheme': 4, 'Gamma Twin': 2, 'Delta Specter': 2 };
  assert.deepEqual(
    sortCatalogCards(sample, { sort: 'amount', getOwned: c => owned[c.name] }).map(c => c.name),
    ['Beta Scheme', 'Delta Specter', 'Gamma Twin', 'Alpha Beast'],
  );
  assert.deepEqual(sample.map(c => c.name), before);
});

test('might and vigor sorting always leaves null stats at the end even when reversed', () => {
  assert.deepEqual(
    sortCatalogCards(sample, { sort: 'might' }).map(c => c.name),
    ['Alpha Beast', 'Gamma Twin', 'Delta Specter', 'Beta Scheme'],
  );
  assert.deepEqual(
    sortCatalogCards(sample, { sort: 'might', reversed: true }).map(c => c.name),
    ['Delta Specter', 'Gamma Twin', 'Alpha Beast', 'Beta Scheme'],
  );
  assert.deepEqual(
    sortCatalogCards(sample, { sort: 'vigor' }).map(c => c.name),
    ['Gamma Twin', 'Alpha Beast', 'Delta Specter', 'Beta Scheme'],
  );
  assert.deepEqual(
    sortCatalogCards(sample, { sort: 'vigor', reversed: true }).map(c => c.name),
    ['Delta Specter', 'Alpha Beast', 'Gamma Twin', 'Beta Scheme'],
  );
});
