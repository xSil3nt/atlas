import test from 'node:test';
import assert from 'node:assert/strict';
import { factions, matchesFaction } from '../shared/factions.js';

const matches = (name, resources, subtypes = [], keywords = []) =>
  matchesFaction({ resources, subtypes, keywords }, factions.find(([label]) => label === name)[1]);

test('Titanocracy requires a Blood-only Colossal Titan', () => {
  assert.ok(matches('Titanocracy', ['Blood'], ['Titan', 'Automaton'], ['Colossal']));
  assert.ok(matches('Titanocracy', ['Blood'], ['Titan', 'Abomination'], ['Colossal', 'Sui Generis']));
  assert.ok(!matches('Titanocracy', ['Blood']));
  assert.ok(!matches('Titanocracy', ['Blood'], ['Automaton']));
  assert.ok(!matches('Titanocracy', ['Blood'], ['Titan']));
  assert.ok(!matches('Titanocracy', ['Blood'], [], ['Colossal']));
  assert.ok(!matches('Titanocracy', ['Brain', 'Eye'], ['Titan'], ['Colossal']));
});

test('pairs are exact and Regulus requires three non-Blood organs', () => {
  assert.ok(matches('Vitaleum', ['Brain', 'Heart']));
  assert.ok(!matches('Vitaleum', ['Heart']));
  assert.ok(!matches('Vitaleum', ['Heart', 'Brain', 'Soul']));
  assert.ok(!matches('Children of Regulus', ['Heart', 'Brain', 'Blood']));
  assert.ok(matches('Children of Regulus', ['Heart', 'Brain', 'Soul', 'Blood']));
});
