import test from 'node:test';
import assert from 'node:assert/strict';
import { mountEventBuilder } from '../shared/event-builder.js';

function fakeRoot() {
  const listeners = new Map();
  return {
    innerHTML: '',
    addEventListener(type, listener) { listeners.set(type, listener); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    dispatch(type, action, data = {}) {
      const target = { value: data.value, dataset: { action, ...data }, closest: () => ({ dataset: { action, ...data } }) };
      return listeners.get(type)({ target });
    },
  };
}

test('event builder edits and submits an event copy with the visible submitted revision', async () => {
  const priorStorage = globalThis.sessionStorage;
  const saved = new Map();
  globalThis.sessionStorage = {
    getItem: key => saved.get(key) || null,
    setItem: (key, value) => saved.set(key, value),
    removeItem: key => saved.delete(key),
  };
  const calls = [];
  const root = fakeRoot();
  const catalog = { decks: { blood: [{ path: 'Blood/a.png', name: 'A card' }] }, resources: [] };
  const fetcher = async (url, options = {}) => {
    calls.push({ url, options });
    if (url === '/api/me') return { ok: true, json: async () => ({ user: { role: 'user' }, csrf: 'csrf-token' }) };
    if (options.method === 'PUT') return { ok: true, json: async () => ({ submission: {
      revision: 3, deck: JSON.parse(options.body).deck, submittedAt: '2026-12-12T10:00:00Z', digest: 'receipt-hash',
    }, receipt: { verifyUrl: 'https://atlas.shazin.dev/verify/abc' } }) };
    return { ok: true, json: async () => ({ event: {
      id: 'event-1', title: 'Test event', mode: 'normal', status: 'building', deadlines: { build: '2026-12-12T11:00:00Z' },
    }, submission: { revision: 2, deck: { main: {}, resource: {} }, submittedAt: '2026-12-12T09:00:00Z', digest: 'old-hash' } }) };
  };
  try {
    const builder = mountEventBuilder({ root, eventId: 'event-1', catalog, fetcher });
    await builder.ready;
    assert.match(root.innerHTML, /Last submitted revision: <strong>2<\/strong>/);
    assert.match(root.innerHTML, /data-filter="main"/);
    assert.match(root.innerHTML, /type="number"/);
    await root.dispatch('change', 'set-count', { section: 'main', path: 'Blood/a.png', value: '3' });
    assert.deepEqual(builder.getDeck().main, { 'Blood/a.png': 3 });
    await root.dispatch('click', 'submit');
    const submission = calls.find(call => call.options.method === 'PUT');
    assert.equal(JSON.parse(submission.options.body).expectedRevision, 2);
    assert.equal(submission.options.headers['X-Atlas-CSRF'], 'csrf-token');
    assert.deepEqual(JSON.parse(submission.options.body).deck.main, { 'Blood/a.png': 3 });
    assert.match(root.innerHTML, /Last submitted revision: <strong>3<\/strong>/);
    assert.match(root.innerHTML, /https:\/\/atlas\.shazin\.dev\/verify\/abc/);
    assert.ok(!calls.some(call => call.url.includes('casual')));
  } finally {
    if (priorStorage === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = priorStorage;
  }
});

test('event builder allocates and reveals Limited packs through the event endpoints', async () => {
  const priorStorage = globalThis.sessionStorage;
  globalThis.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  const urls = [];
  const root = fakeRoot();
  const fetcher = async (url, options = {}) => {
    urls.push(url);
    if (url === '/api/me') return { ok: true, json: async () => ({ user: { role: 'user' }, csrf: 'csrf-token' }) };
    if (url.endsWith('/packs')) return { ok: true, json: async () => ({ packsOpened: 0, packCount: 2, inventory: {}, lastPack: null }) };
    if (url.endsWith('/packs/0/open')) return { ok: true, json: async () => ({
      index: 0, openedCount: 1, inventory: { 'Blood/a.png': 1 }, pack: [{ path: 'Blood/a.png', name: 'A card' }],
    }) };
    return { ok: true, json: async () => ({ event: {
      id: 'limited-1', title: 'Limited event', mode: 'pack', status: 'building', settings: { pack_count: 2 },
      entrant: { packsOpened: 0, inventory: {} },
    }, submission: null }) };
  };
  try {
    const builder = mountEventBuilder({ root, eventId: 'limited-1', catalog: { decks: {}, resources: [] }, fetcher });
    await builder.ready;
    await root.dispatch('click', 'open-pack');
    assert.ok(urls.includes('/api/events/limited-1/packs'));
    assert.ok(urls.includes('/api/events/limited-1/packs/0/open'));
    assert.match(root.innerHTML, /Pack 1 opened/);
    assert.match(root.innerHTML, /A card/);
  } finally {
    if (priorStorage === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = priorStorage;
  }
});

test('a registered sheet uses the locked submission even when the working list differs', async () => {
  const root = fakeRoot();
  const deck = { main: { 'Blood/a.png': 3 }, resource: {} };
  const exports = [];
  const builder = mountEventBuilder({
    root, eventId: 'locked-event', catalog: { decks: {}, resources: [] },
    initialDeck: { main: { 'Blood/draft.png': 3 }, resource: {} },
    onExport: (section, value) => exports.push({ section, deck: value }),
    fetcher: async path => Response.json(path === '/api/me' ? { user: { role: 'user' }, csrf: 'fixture' } : {
      event: { mode: 'normal', status: 'locked' },
      submission: { revision: 1, deck },
    }),
  });
  await builder.ready;
  assert.match(root.innerHTML, /Download registered main sheet/);
  await root.dispatch('click', 'export', { section: 'main' });
  assert.deepEqual(exports, [{ section: 'main', deck }]);
});
