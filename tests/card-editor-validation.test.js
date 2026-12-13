import test from 'node:test';
import assert from 'node:assert/strict';
import metadata from './fixtures/cards-metadata.json' with { type: 'json' };
import {
  findDuplicateCardNames,
  inspectPng,
  validateCardCatalog,
  validateCardChanges,
  validateCardPath,
} from '../shared/card-editor-validation.js';

test('validates the current catalog and permits repeated printed IDs', () => {
  assert.deepEqual(validateCardCatalog(metadata), []);
  const repeated = { ...metadata, cards: metadata.cards.map(card => ({ ...card, id: 'same printed number' })) };
  assert.deepEqual(validateCardCatalog(repeated), []);
});

test('validates safe paths while allowing exact replacement and catching case or Unicode collisions', () => {
  assert.deepEqual(validateCardPath('cards/Blood/Artwork.png', ['Blood/Other.png']), []);
  assert.deepEqual(validateCardPath('Blood/Card.png', ['Blood/Card.png']), []);
  assert.ok(validateCardPath('../secrets.png').length);
  assert.ok(validateCardPath('Blood/Cafe\u0301.png', ['Blood/Café.png']).some(error => error.includes('collides')));
  assert.ok(validateCardPath('Blood/card.PNG', ['Blood/Card.png']).some(error => error.includes('collides')));
});

test('checks PNG signature and IHDR dimensions', () => {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  bytes.set([73, 72, 68, 82], 12);
  new DataView(bytes.buffer).setUint32(16, 800);
  new DataView(bytes.buffer).setUint32(20, 1200);
  assert.deepEqual(inspectPng(bytes), { width: 800, height: 1200 });
  assert.throws(() => inspectPng(new Uint8Array(24)), /valid PNG/);
  new DataView(bytes.buffer).setUint32(20, 0);
  assert.throws(() => inspectPng(bytes), /dimensions/);
});

test('validates explicit metadata changes and reports duplicate names separately', () => {
  assert.deepEqual(validateCardChanges(metadata, { 'metadata.json': JSON.stringify(metadata) }), []);
  assert.ok(validateCardChanges(metadata, { 'metadata.json': '{' }).some(error => error.includes('valid JSON')));
  const duplicateNames = { ...metadata, cards: [...metadata.cards, { ...metadata.cards[0], id: 'different' }] };
  assert.deepEqual(findDuplicateCardNames(duplicateNames), [metadata.cards[0].name]);
});

test('allows negative integer might and vigor stats while rejecting non-integers', () => {
  const withNegativeStats = structuredClone(metadata);
  withNegativeStats.cards[0].might = -2;
  withNegativeStats.cards[0].vigor = -2;
  assert.deepEqual(validateCardCatalog(withNegativeStats), []);

  const withFloatStat = structuredClone(metadata);
  withFloatStat.cards[0].might = 1.5;
  assert.ok(validateCardCatalog(withFloatStat).some(error => error.includes('must be a whole number')));
});
