import test from 'node:test';
import assert from 'node:assert/strict';
import { nextPackFrom } from '../packs/src/scene.js';

const serverPack = Array.from({ length: 12 }, (_, index) => ({
  name: `Server card ${index + 1}`, path: `Deck/card-${index + 1}.png`,
  rarity: index ? 'Common' : 'Ingenious', slotRole: index ? 'Common' : 'Ingenious',
}));

test('event opener consumes the server pack and never invokes the casual factory', async () => {
  let casualFactoryCalls = 0;
  let serverCalls = 0;
  const resolved = await nextPackFrom({
    factory() { casualFactoryCalls++; return []; },
    async getNextPack() { serverCalls++; return serverPack; },
  });
  assert.equal(resolved, serverPack);
  assert.equal(serverCalls, 1);
  assert.equal(casualFactoryCalls, 0);
});

test('casual opener keeps using its existing generated pack factory', async () => {
  let calls = 0;
  const resolved = await nextPackFrom({
    factory(fresh) { calls += Number(fresh); return serverPack; },
  });
  assert.equal(resolved, serverPack);
  assert.equal(calls, 1);
});

test('event opener rejects an unavailable server pack before rendering it', async () => {
  await assert.rejects(nextPackFrom({ getNextPack: async () => null, factory: () => serverPack }), /next pack is unavailable/);
});
