import test from 'node:test';
import assert from 'node:assert/strict';
import { accountDecksKey, clearAccountDeckCache, createLocalDeck, importKey, LOCAL_DECKS_KEY, normalizeSavedDeck, readAccountDeckState, readLocalDecks, safeLocalStorage, selectedImportPreview, snapshotImportId, stableDeckContents, writeAccountDeckState, writeLocalDecks } from '../shared/local-decks.js';

function memoryStorage(initial = null) {
  const values = new Map(initial ? [[LOCAL_DECKS_KEY, initial]] : []);
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
}

test('local named decks persist normalized sections, notes and mode without touching working storage', () => {
  const storage = memoryStorage();
  const deck = createLocalDeck({ name: '  Evening list ', mode: 'pack', notes: 'Try more resource cards',
    cover: 'A/one.png', favorite: true, contents: { main: { 'B\\two.png': 2, 'A/one.png': 1 }, resource: { 'Corpse/c.png': 0 } }, casualPool: { 'Card/x.png': 3 }, packsOpened: 99 }, { id: 'local-1' });
  assert.equal(deck.name, 'Evening list');
  assert.deepEqual(deck.contents.main, { 'A/one.png': 1, 'B/two.png': 2 });
  assert.deepEqual(deck.contents.resource, {});
  assert.equal(deck.packsOpened, 6);
  assert.equal(deck.cover, 'A/one.png');
  assert.equal(deck.favorite, true);
  assert.equal(writeLocalDecks([deck], storage).ok, true);
  assert.deepEqual(readLocalDecks(storage).decks, [deck]);
});

test('invalid or unavailable local storage reports failure instead of erasing recoverable data', () => {
  assert.equal(readLocalDecks(memoryStorage('not json')).failed, true);
  const blocked = { getItem: () => null, setItem: () => { throw Error('quota'); } };
  assert.equal(writeLocalDecks([createLocalDeck({})], blocked).ok, false);
});

test('guest import preview includes a nonempty working deck and deterministic retry key', async () => {
  const guest = { mode: 'anarchy', contents: { main: { x: 1 }, resource: {} }, casualPool: {} };
  const preview = selectedImportPreview([normalizeSavedDeck({ id: 'one', name: 'Saved' })], guest);
  assert.deepEqual(preview.map(item => [item.id, item.name, item.selected]), [
    ['one', 'Saved', true], ['current-working-deck', 'Current working deck', true],
  ]);
  assert.equal(importKey('user-7', 'one'), importKey('user-7', 'one'));
  assert.equal(await snapshotImportId(guest), await snapshotImportId(guest));
  assert.notEqual(await snapshotImportId(guest), await snapshotImportId({ ...guest, contents: { main: { x: 2 }, resource: {} } }));
  assert.notDeepEqual(stableDeckContents({ mode: 'normal', contents: { main: { x: 1 } } }), stableDeckContents({ mode: 'normal', contents: { main: { x: 2 } } }));
});

test('pending account edits and conflicts are isolated by account key', () => {
  const storage = memoryStorage();
  const first = { decks: [{ id: 'cloud-a' }], pending: [{ key: 'op-a', kind: 'patch' }], conflicts: [{ id: 'copy-a' }] };
  assert.equal(writeAccountDeckState('user-a', first, storage).ok, true);
  assert.equal(accountDecksKey('user-a') !== accountDecksKey('user-b'), true);
  assert.deepEqual(readAccountDeckState('user-a', storage), { ...first, failed: false });
  assert.deepEqual(readAccountDeckState('user-b', storage), { decks: [], pending: [], conflicts: [], failed: false });
});

test('account cache can be cleared after successful sign-out without removing guest decks', () => {
  const storage = memoryStorage();
  const guest = createLocalDeck({ name: 'Guest deck' }, { id: 'guest' });
  writeLocalDecks([guest], storage);
  writeAccountDeckState('user-a', { decks: [{ id: 'cloud' }], pending: [], conflicts: [] }, storage);
  assert.equal(clearAccountDeckCache('user-a', storage).ok, true);
  assert.deepEqual(readAccountDeckState('user-a', storage).decks, []);
  assert.deepEqual(readLocalDecks(storage).decks, [guest]);
});

test('localStorage access failures are caught before touching deck data', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw Error('blocked'); } });
  try {
    assert.equal(safeLocalStorage(), null);
    assert.equal(readLocalDecks().failed, false);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  }
});
