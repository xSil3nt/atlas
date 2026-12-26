import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildCardCatalog } from '../shared/catalog.js';
import { totalCards } from '../shared/inventory.js';
import { validateTournamentDeck } from '../shared/deck-rules.js';
import { STARTER_DECKS, starterDecksUsingPath } from '../shared/starter-decks.js';

const rawMetadata = JSON.parse(readFileSync(new URL('./fixtures/cards-metadata.json', import.meta.url), 'utf8'));
const catalog = buildCardCatalog(rawMetadata, path => `https://example.com/${path}`);
const allPaths = new Set([
  ...Object.values(catalog.decks).flat().map(card => card.path),
  ...catalog.resources.map(card => card.path),
]);

test('all starter decks include 40 main cards, 20 matching common resource cards, and valid covers', () => {
  assert.deepEqual(Object.keys(STARTER_DECKS), ['Heart', 'Brain', 'Soul', 'Eye']);

  for (const [key, starter] of Object.entries(STARTER_DECKS)) {
    assert.ok(starter.title, `${key} needs a title`);
    assert.ok(allPaths.has(starter.cover), `${key} cover path missing from catalog: ${starter.cover}`);
    assert.equal(totalCards(starter.main), 40, `${key} main deck must have 40 cards`);
    assert.equal(totalCards(starter.resource), 20, `${key} resource deck must have 20 cards`);

    const resourceEntries = Object.entries(starter.resource);
    assert.equal(resourceEntries.length, 1, `${key} resource deck should use a single common resource card`);
    const resourceCard = catalog.resources.find(card => card.path === resourceEntries[0][0]);
    assert.equal(resourceCard?.resourceType, 'common');
    assert.deepEqual(resourceCard?.resources, [key]);

    const checked = validateTournamentDeck({
      mode: 'normal',
      main: starter.main,
      resource: starter.resource,
      catalog,
    });
    assert.equal(checked.valid, true, `${key} failed validation: ${JSON.stringify(checked.errors)}`);
  }
});

test('starterDecksUsingPath identifies shared main cards, resource corpses, and normalized paths', () => {
  const shared = starterDecksUsingPath('Blood\\Altar Familiar.png');
  assert.equal(shared.length, 4);
  assert.deepEqual(starterDecksUsingPath('Resource/Common/Animal Carcass.png'), ['Heart (Thrill of the Hunt)']);
  assert.deepEqual(starterDecksUsingPath('Eye/Nonexistent.png'), []);
});
