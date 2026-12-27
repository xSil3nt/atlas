import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ORIGIN, callRoute, seedAccount } from './api-helper.js';
import { createMemoryD1 } from './d1-helper.js';
import { buildCardCatalog } from '../shared/catalog.js';
import { accountsRoute } from '../worker/accounts.js';
import { eventsRoute, loadEventPreview } from '../worker/events.js';

const sha = 'a'.repeat(40);
const rawMeta = JSON.parse(readFileSync(new URL('./fixtures/cards-metadata.json', import.meta.url), 'utf8'));
const catalog = buildCardCatalog(rawMeta, path => `https://example.com/${path}`);

const ids = {
  admin: 'a'.repeat(64),
  p1: '1'.repeat(64),
  p2: '2'.repeat(64),
  p3: '3'.repeat(64),
  p4: '4'.repeat(64),
};

function makeLegalDeck(mode) {
  const mainCards = Object.values(catalog.decks).flat();
  const resCards = catalog.resources;
  const needMain = mode === 'pack' ? 25 : 40;
  const needRes = mode === 'pack' ? 10 : 20;
  const main = {};
  let mainCount = 0;
  for (const card of mainCards) {
    if (mainCount >= needMain) break;
    const take = Math.min(3, needMain - mainCount);
    main[card.path] = take;
    mainCount += take;
  }
  const commonRes = resCards.find(c => c.resourceType === 'common') || resCards[0];
  return { main, resource: { [commonRes.path]: needRes } };
}

async function fixture() {
  const { sql, DB } = createMemoryD1();

  const actors = {
    admin: await seedAccount(sql, { id: ids.admin, discordId: '100000000000000001', name: 'Host', role: 'admin', tokenChar: 'a' }),
    p1: await seedAccount(sql, { id: ids.p1, discordId: '100000000000000002', name: 'P1', tokenChar: '1' }),
    p2: await seedAccount(sql, { id: ids.p2, discordId: '100000000000000003', name: 'P2', tokenChar: '2' }),
    p3: await seedAccount(sql, { id: ids.p3, discordId: '100000000000000004', name: 'P3', tokenChar: '3' }),
    p4: await seedAccount(sql, { id: ids.p4, discordId: '100000000000000005', name: 'P4', tokenChar: '4' }),
  };
  sql.prepare('INSERT INTO current_catalog(singleton,sha,checked_at,catalog) VALUES (1, ?, unixepoch(), ?)')
    .run(sha, JSON.stringify({ ...catalog, sha }));

  return { sql, actors, env: { DB, APP_ORIGIN: ORIGIN } };
}

function rule(f, eventId, match, action, game, playerId, confirmReset = false) {
  return call(f, `/api/events/${eventId}/matches/${match}/resolve`, 'admin', 'POST', {
    action, game, playerId, confirmReset,
  });
}

function call(f, path, actor, method = 'GET', body, route = eventsRoute) {
  return callRoute(route, f.env, path, { method, body, auth: actor ? f.actors[actor] : null });
}

test('full Constructed tournament lifecycle: create, join, seed, submit decks, start, report, dispute, resolve, complete', async () => {
  const f = await fixture();

  // Invalid create rejected
  assert.equal((await call(f, '/api/events', 'p1', 'POST', { title: 'Test', mode: 'normal' })).status, 403);
  assert.equal((await call(f, '/api/events', 'admin', 'POST', { title: '', mode: 'normal' })).status, 400);
  assert.equal((await call(f, '/api/events', 'admin', 'POST', { title: 'Bad packs', mode: 'pack', packCount: 20 })).status, 400);

  // Create Constructed tournament with no deadline
  const created = await (await call(f, '/api/events', 'admin', 'POST', { title: 'Friday Constructed', mode: 'normal' })).json();
  const eventId = created.event.id;
  assert.equal(created.event.status, 'open');
  assert.equal(created.event.signupClosesAt, null);

  // Players join; p1 submits deck inline on join; p2..p4 join cleanly
  const deck = makeLegalDeck('normal');
  const joinP1 = await call(f, `/api/events/${eventId}/join`, 'p1', 'POST', { deck });
  assert.equal(joinP1.status, 201);
  assert.equal((await call(f, `/api/events/${eventId}/join`, 'p2', 'POST')).status, 201);
  assert.equal((await call(f, `/api/events/${eventId}/join`, 'p3', 'POST')).status, 201);
  assert.equal((await call(f, `/api/events/${eventId}/join`, 'p4', 'POST')).status, 201);

  // p2 submits deck via PUT /deck
  assert.equal((await call(f, `/api/events/${eventId}/deck`, 'p2', 'PUT', { deck })).status, 200);

  // Open deck privacy: p2 cannot see p1's deck while open, but admin & p1 can
  const p2ViewOpen = await (await call(f, `/api/events/${eventId}`, 'p2')).json();
  assert.equal(p2ViewOpen.players.find(p => p.userId === ids.p1).deck, null);
  assert.ok(p2ViewOpen.players.find(p => p.userId === ids.p2).deck);
  assert.equal('deck' in p2ViewOpen.me, false);
  assert.equal(p2ViewOpen.matches.length, 7);

  // Admin reorders seeds, shuffles, kicks p4, and p4 rejoins
  const reorder = await call(f, `/api/events/${eventId}`, 'admin', 'PATCH', { seeds: [ids.p4, ids.p3, ids.p2, ids.p1] });
  assert.equal(reorder.status, 200);
  assert.equal((await reorder.json()).players[0].userId, ids.p4);

  const kick = await call(f, `/api/events/${eventId}`, 'admin', 'PATCH', { removeUserId: ids.p4 });
  assert.equal((await kick.json()).players.length, 3);
  assert.equal((await call(f, `/api/events/${eventId}/join`, 'p4', 'POST')).status, 201);

  // Enforce explicit seed order for predictable bracket
  await call(f, `/api/events/${eventId}`, 'admin', 'PATCH', { seeds: [ids.p1, ids.p2, ids.p3, ids.p4] });

  // Start tournament
  const started = await (await call(f, `/api/events/${eventId}/start`, 'admin', 'POST')).json();
  assert.equal(started.event.status, 'live');
  assert.equal(started.event.publicDecks, false);
  const p3ViewLive = await (await call(f, `/api/events/${eventId}`, 'p3')).json();
  assert.equal(p3ViewLive.players.find(p => p.userId === ids.p1).deck, null);

  // W1-1: p1 vs p4 -> disagree -> admin ruling -> second win
  await call(f, `/api/events/${eventId}/matches/W1-1/report`, 'p1', 'POST', { game: 1, winnerId: ids.p1 });
  let detail = await (await call(f, `/api/events/${eventId}/matches/W1-1/report`, 'p4', 'POST', { game: 1, winnerId: ids.p4 })).json();
  assert.equal(detail.matches.find(m => m.matchId === 'W1-1').status, 'disputed');
  const retry = await call(f, `/api/events/${eventId}/matches/W1-1/report`, 'p4', 'POST', { game: 1, winnerId: ids.p1 });
  assert.equal(retry.status, 409);
  detail = await (await rule(f, eventId, 'W1-1', 'game', 1, ids.p1)).json();
  const first = detail.matches.find(m => m.matchId === 'W1-1');
  assert.deepEqual(first.games, [ids.p1]);
  assert.equal(first.status, 'ready');
  assert.equal(first.p1Pick, null);
  assert.equal((await rule(f, eventId, 'W1-1', 'game', 1, ids.p1)).status, 409);
  await rule(f, eventId, 'W1-1', 'game', 2, ids.p1);

  let finished;
  for (const [match, winner] of [
    ['W1-2', ids.p2], ['W2-1', ids.p1], ['L1-1', ids.p4], ['L2-1', ids.p2], ['GF-1', ids.p1],
  ]) {
    await rule(f, eventId, match, 'game', 1, winner);
    finished = await (await rule(f, eventId, match, 'game', 2, winner)).json();
  }
  assert.equal(finished.event.status, 'completed');
  assert.equal(finished.championId, ids.p1);

  const renamed = await call(f, '/api/account', 'p1', 'PATCH', { name: 'Renamed champion' }, accountsRoute);
  assert.equal(renamed.status, 200);
  const preview = await loadEventPreview(f.env, eventId);
  assert.equal(preview.championName, 'Renamed champion');
  const spectator = await (await call(f, `/api/events/${eventId}`)).json();
  assert.equal(spectator.players.find(p => p.userId === ids.p1).name, 'Renamed champion');
  assert.ok(spectator.players.find(p => p.userId === ids.p1).deck);
  assert.ok(spectator.players.every(p => Boolean(p.deck) === p.hasDeck));

  // Admin edits W1-1 after downstream matches ran -> requires confirmation
  const needsConfirm = await rule(f, eventId, 'W1-1', 'reopen', 3);
  assert.equal(needsConfirm.status, 409);
  const confirmPayload = await needsConfirm.json();
  assert.equal(confirmPayload.requiresConfirm, true);
  assert.ok(confirmPayload.affectedCount >= 3);

  // Confirm reset -> reopens tournament cleanly and clears downstream matches
  const reopened = await (await rule(f, eventId, 'W1-1', 'reopen', 3, null, true)).json();
  assert.deepEqual(reopened.matches.find(m => m.matchId === 'W1-1').games, [ids.p1]);
  assert.deepEqual(reopened.matches.find(m => m.matchId === 'W2-1').games, []);
  assert.equal(reopened.event.status, 'live');
  assert.equal(reopened.championId, null);
  assert.equal(reopened.matches.find(m => m.matchId === 'W1-1').winnerId, null);
  assert.equal(reopened.matches.find(m => m.matchId === 'W2-1').winnerId, null);
  assert.equal(reopened.matches.find(m => m.matchId === 'W1-2').winnerId, ids.p2); // sibling unaffected
});

test('creator can publish decks before start', async () => {
  const f = await fixture();
  const { event } = await (await call(f, '/api/events', 'admin', 'POST', { title: 'Cup', mode: 'normal' })).json();
  const path = `/api/events/${event.id}`;
  await call(f, path + '/join', 'p1', 'POST', { deck: makeLegalDeck('normal') });
  await call(f, path + '/join', 'p2', 'POST');
  const updated = await (await call(f, path, 'admin', 'PATCH', { publicDecks: true })).json();
  assert.equal(updated.event.publicDecks, true);
  assert.equal(updated.isCreator, true);
  assert.equal((await (await call(f, path)).json()).players[0].deck, null);
  await call(f, path + '/start', 'admin', 'POST');
  assert.ok((await (await call(f, path)).json()).players.find(p => p.userId === ids.p1).deck);
});

test('Limited tournament: packs unlock on start, deck locks on submit, match reporting gated on both decks', async () => {
  const f = await fixture();
  const created = await (await call(f, '/api/events', 'admin', 'POST', {
    title: 'Saturday Sealed', publicDecks: true, mode: 'pack', packCount: 6,
  })).json();
  const eventId = created.event.id;

  await call(f, `/api/events/${eventId}/join`, 'p1', 'POST');
  await call(f, `/api/events/${eventId}/join`, 'p2', 'POST');

  // Cannot open packs or submit Limited deck before start
  assert.equal((await call(f, `/api/events/${eventId}/packs/open`, 'p1', 'POST')).status, 409);
  assert.equal((await call(f, `/api/events/${eventId}/deck`, 'p1', 'PUT', { deck: makeLegalDeck('pack') })).status, 409);

  await call(f, `/api/events/${eventId}/start`, 'admin', 'POST');

  // Open all 6 packs for both players
  for (const actor of ['p1', 'p2']) {
    for (let i = 0; i < 6; i += 1) {
      const res = await call(f, `/api/events/${eventId}/packs/open`, actor, 'POST');
      assert.equal(res.status, 200);
      const packData = await res.json();
      assert.equal(packData.pack.length, 12);
      assert.ok(packData.pack.every(card => card.url && card.name && card.slotRole));
      const stored = f.sql.prepare('SELECT packs FROM event_players WHERE event_id=? AND user_id=?').get(eventId, ids[actor]);
      assert.deepEqual(Object.keys(JSON.parse(stored.packs)[i][0]).sort(), ['path', 'slotRole']);
      assert.equal(packData.packsOpened, i + 1);
    }
    assert.equal((await call(f, `/api/events/${eventId}/packs/open`, actor, 'POST')).status, 409);
  }

  // Build legal 25+10 deck from p1's opened inventory
  const p1Detail = await (await call(f, `/api/events/${eventId}`, 'p1')).json();
  const p1Main = {};
  let count = 0;
  for (const [path, owned] of Object.entries(p1Detail.me.inventory)) {
    if (!path.startsWith('Resource/') && count < 25) {
      const take = Math.min(owned, 25 - count);
      p1Main[path] = take;
      count += take;
    }
  }
  const commonRes = catalog.resources.find(c => c.resourceType === 'common');
  const p1Deck = { main: p1Main, resource: { [commonRes.path]: 10 } };

  // Submitting locks p1's deck
  assert.equal((await call(f, `/api/events/${eventId}/deck`, 'p1', 'PUT', { deck: p1Deck })).status, 200);
  assert.equal((await call(f, `/api/events/${eventId}/deck`, 'p1', 'PUT', { deck: p1Deck })).status, 409);

  // p2 cannot view p1's locked deck yet, and match reporting is blocked until p2 submits
  const p2Before = await (await call(f, `/api/events/${eventId}`, 'p2')).json();
  assert.equal(p2Before.players.find(p => p.userId === ids.p1).deck, null);
  assert.equal((await call(f, `/api/events/${eventId}/matches/GF-1/report`, 'p1', 'POST', { game: 1, winnerId: ids.p1 })).status, 409);

  // Build & submit p2's deck
  const p2Main = {};
  count = 0;
  for (const [path, owned] of Object.entries(p2Before.me.inventory)) {
    if (!path.startsWith('Resource/') && count < 25) {
      const take = Math.min(owned, 25 - count);
      p2Main[path] = take;
      count += take;
    }
  }
  await call(f, `/api/events/${eventId}/deck`, 'p2', 'PUT', { deck: { main: p2Main, resource: { [commonRes.path]: 10 } } });

  // Now p2 can see p1's deck and both can report
  const p2After = await (await call(f, `/api/events/${eventId}`, 'p2')).json();
  assert.ok(p2After.players.find(p => p.userId === ids.p1).deck);
  assert.equal((await call(f, `/api/events/${eventId}/matches/GF-1/report`, 'p1', 'POST', { game: 1, winnerId: ids.p1 })).status, 200);
  const report = (actor, game, winnerId) => call(f, `/api/events/${eventId}/matches/GF-1/report`, actor, 'POST', { game, winnerId });
  const one = await (await report('p2', 1, ids.p1)).json();
  assert.equal(one.event.status, 'live');
  assert.deepEqual(one.matches[0].games, [ids.p1]);
  const simultaneous = await Promise.all([report('p1', 2, ids.p2), report('p2', 2, ids.p2)]);
  assert.deepEqual(simultaneous.map(res => res.status), [200, 200]);
  assert.equal((await report('p1', 2, ids.p2)).status, 409);
  await report('p2', 3, ids.p1);
  const done = await (await report('p1', 3, ids.p1)).json();
  assert.deepEqual(done.matches[0].games, [ids.p1, ids.p2, ids.p1]);
  assert.equal(done.event.status, 'completed');
});

test('signup deadline, close/reopen, leave re-compacts seeds, admin account erasure', async () => {
  const f = await fixture();
  const future = Math.floor(Date.now() / 1000) + 3600;
  const created = await (await call(f, '/api/events', 'admin', 'POST', {
    title: 'Anarchy Night', mode: 'anarchy', signupClosesAt: future,
  })).json();
  const eventId = created.event.id;

  await call(f, `/api/events/${eventId}/join`, 'p1', 'POST');
  await call(f, `/api/events/${eventId}/join`, 'p2', 'POST');
  await call(f, `/api/events/${eventId}/leave`, 'p1', 'POST');

  // Seed re-compacted to 1 for p2
  let detail = await (await call(f, `/api/events/${eventId}`, 'p2')).json();
  assert.equal(detail.players.length, 1);
  assert.equal(detail.players[0].seed, 1);

  // Expired signup_closes_at blocks join until admin reopens
  f.sql.prepare('UPDATE events SET signup_closes_at = unixepoch() - 10 WHERE id = ?').run(eventId);
  assert.equal((await call(f, `/api/events/${eventId}/join`, 'p1', 'POST')).status, 409);
  await call(f, `/api/events/${eventId}`, 'admin', 'PATCH', { signupsClosed: false });
  assert.equal((await call(f, `/api/events/${eventId}/join`, 'p1', 'POST')).status, 201);

  // Deleting account removes open event signup
  assert.equal((await call(f, '/api/admin/accounts/' + ids.p1, 'admin', 'DELETE', { confirm: 'delete' }, accountsRoute)).status, 200);
  detail = await (await call(f, `/api/events/${eventId}`, 'admin')).json();
  assert.equal(detail.players.some(p => p.userId === ids.p1), false);

  // Delete tournament removes event
  assert.equal((await call(f, `/api/events/${eventId}`, 'admin', 'DELETE')).status, 200);
  assert.equal((await call(f, `/api/events/${eventId}`, 'admin')).status, 404);
});

test('3-player tournament edit whose only downstream match is an auto-bye skips confirm prompt and updates bye winner', async () => {
  const f = await fixture();
  const created = await (await call(f, '/api/events', 'admin', 'POST', { title: 'Three Player Cup', mode: 'normal' })).json();
  const eventId = created.event.id;

  await call(f, `/api/events/${eventId}/join`, 'p1', 'POST');
  await call(f, `/api/events/${eventId}/join`, 'p2', 'POST');
  await call(f, `/api/events/${eventId}/join`, 'p3', 'POST');
  await call(f, `/api/events/${eventId}/start`, 'admin', 'POST');

  // Resolve W1-2: p2 beats p3 -> L1-1 auto-resolves as bye for p3
  const first = await (await rule(f, eventId, 'W1-2', 'dq', 1, ids.p3)).json();
  assert.deepEqual(first.matches.find(m => m.matchId === 'W1-2').games, []);
  assert.equal(first.matches.find(m => m.matchId === 'L1-1').status, 'bye');
  assert.equal(first.matches.find(m => m.matchId === 'L1-1').winnerId, ids.p3);

  // Admin edits W1-2 directly (no confirmReset needed because L1-1 is an auto-bye)
  assert.equal((await rule(f, eventId, 'W1-2', 'reopen', 1)).status, 200);
  await rule(f, eventId, 'W1-2', 'game', 1, ids.p2);
  await rule(f, eventId, 'W1-2', 'undo', 2);
  await rule(f, eventId, 'W1-2', 'game', 1, ids.p2);
  const edited = await rule(f, eventId, 'W1-2', 'dq', 2, ids.p2);
  assert.equal(edited.status, 200);
  const editedData = await edited.json();
  const dq = editedData.matches.find(m => m.matchId === 'W1-2');
  assert.equal(dq.dqId, ids.p2);
  assert.deepEqual(dq.games, [ids.p2]);
  const restored = await (await rule(f, eventId, 'W1-2', 'reopen', 2)).json();
  assert.deepEqual(restored.matches.find(m => m.matchId === 'W1-2').games, [ids.p2]);
  assert.equal(editedData.matches.find(m => m.matchId === 'W1-2').winnerId, ids.p3);
  assert.equal(editedData.matches.find(m => m.matchId === 'L1-1').winnerId, ids.p2);
  assert.equal(editedData.matches.find(m => m.matchId === 'L2-1').player2Id, ids.p2);
});

test('custom seeding updates preview bracket, persists into live start, and rejects invalid/non-admin/live edits', async () => {
  const f = await fixture();
  const created = await (await call(f, '/api/events', 'admin', 'POST', { title: 'Custom Seed Open', mode: 'normal' })).json();
  const eventId = created.event.id;

  await call(f, `/api/events/${eventId}/join`, 'p1', 'POST');
  await call(f, `/api/events/${eventId}/join`, 'p2', 'POST');
  await call(f, `/api/events/${eventId}/join`, 'p3', 'POST');
  await call(f, `/api/events/${eventId}/join`, 'p4', 'POST');

  // Non-admin cannot edit seeds
  assert.equal((await call(f, `/api/events/${eventId}`, 'p1', 'PATCH', {
    seeds: [ids.p4, ids.p3, ids.p2, ids.p1],
  })).status, 403);

  // Invalid seed arrays rejected without mutating existing seeds
  for (const badSeeds of [
    [ids.p1, ids.p2, ids.p3],
    [ids.p1, ids.p1, ids.p2, ids.p3],
    [ids.p1, ids.p2, ids.p3, 'f'.repeat(64)],
  ]) {
    assert.equal((await call(f, `/api/events/${eventId}`, 'admin', 'PATCH', { seeds: badSeeds })).status, 400);
  }
  const intact = await (await call(f, `/api/events/${eventId}`, 'admin')).json();
  assert.deepEqual(intact.players.map(p => [p.userId, p.seed]), [
    [ids.p1, 1],
    [ids.p2, 2],
    [ids.p3, 3],
    [ids.p4, 4],
  ]);

  // Valid custom seed order updates seeds and bracket preview
  const customOrder = [ids.p4, ids.p2, ids.p1, ids.p3];
  const patched = await call(f, `/api/events/${eventId}`, 'admin', 'PATCH', { seeds: customOrder });
  assert.equal(patched.status, 200);
  const patchedData = await patched.json();
  assert.deepEqual(patchedData.players.map(p => [p.userId, p.seed]), [
    [ids.p4, 1],
    [ids.p2, 2],
    [ids.p1, 3],
    [ids.p3, 4],
  ]);
  assert.equal(patchedData.matches.find(m => m.matchId === 'W1-1').player1Id, ids.p4);
  assert.equal(patchedData.matches.find(m => m.matchId === 'W1-1').player2Id, ids.p3);
  assert.equal(patchedData.matches.find(m => m.matchId === 'W1-2').player1Id, ids.p2);
  assert.equal(patchedData.matches.find(m => m.matchId === 'W1-2').player2Id, ids.p1);

  // Starting tournament preserves custom seed matchups in live bracket
  const started = await (await call(f, `/api/events/${eventId}/start`, 'admin', 'POST')).json();
  assert.equal(started.event.status, 'live');
  assert.equal(started.matches.find(m => m.matchId === 'W1-1').player1Id, ids.p4);
  assert.equal(started.matches.find(m => m.matchId === 'W1-1').player2Id, ids.p3);
  assert.equal(started.matches.find(m => m.matchId === 'W1-2').player1Id, ids.p2);
  assert.equal(started.matches.find(m => m.matchId === 'W1-2').player2Id, ids.p1);

  // Seed edits rejected once live
  assert.equal((await call(f, `/api/events/${eventId}`, 'admin', 'PATCH', {
    seeds: [ids.p1, ids.p2, ids.p3, ids.p4],
  })).status, 409);
});

test('tournament player names reflect live account display name updates', async () => {
  const f = await fixture();
  const created = await (await call(f, '/api/events', 'admin', 'POST', { title: 'Rename Test', mode: 'normal' })).json();
  const eventId = created.event.id;

  await call(f, `/api/events/${eventId}/join`, 'p1', 'POST');
  await call(f, `/api/events/${eventId}/join`, 'p2', 'POST');

  // Admin renames p1
  const renameAdmin = await call(f, `/api/admin/accounts/${ids.p1}`, 'admin', 'PATCH', {
    role: 'user',
    name: 'New P1 Name',
  }, accountsRoute);
  assert.equal(renameAdmin.status, 200);

  // p2 renames self
  const renameSelf = await call(f, '/api/account', 'p2', 'PATCH', { name: 'New P2 Name' }, accountsRoute);
  assert.equal(renameSelf.status, 200);

  const detail = await (await call(f, `/api/events/${eventId}`, 'admin')).json();
  assert.equal(detail.players.find(p => p.userId === ids.p1).name, 'New P1 Name');
  assert.equal(detail.players.find(p => p.userId === ids.p2).name, 'New P2 Name');
});

test('a 12-player Limited bracket carries set losses through byes and a finals reset', async () => {
  const f = await fixture();
  const { event } = await (await call(f, '/api/events', 'admin', 'POST', {
    title: 'Sealed', mode: 'pack', packCount: 6,
  })).json();
  const path = `/api/events/${event.id}`;
  for (let i = 1; i <= 12; i++) {
    const actor = `p${i}`;
    if (!f.actors[actor]) {
      f.actors[actor] = await seedAccount(f.sql, {
        id: i.toString(16).padStart(64, '0'), name: actor,
        discordId: String(20000 + i), token: i.toString(16).padStart(64, '0'),
      });
    }
    assert.equal((await call(f, path + '/join', actor, 'POST')).status, 201);
  }

  let detail = await (await call(f, path + '/start', 'admin', 'POST')).json();
  for (let i = 0; i < 23; i++) {
    const match = detail.matches.find(m => m.status === 'ready');
    assert.ok(match, `No playable match after ${i} sets`);
    const loser = match.matchId === 'GF-1' ? match.player1Id : match.player2Id;
    const res = await rule(f, event.id, match.matchId, 'dq', 1, loser);
    assert.equal(res.status, 200);
    detail = await res.json();
  }
  assert.equal(detail.event.status, 'completed');
  assert.equal(detail.players.length, 12);
  assert.equal(detail.matches.find(m => m.matchId === 'GF-2').status, 'done');
  assert.ok(detail.matches.every(m => !m.games.length));
});
