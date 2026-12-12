import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { digest } from '../worker/auth.js';
import { eventDeckEntrantData, eventDecksRoute } from '../worker/event-decks.js';

const origin = 'https://atlas.shazin.dev';
const eventId = 'e'.repeat(64);
const userId = 'u'.repeat(64);
const token = 'b'.repeat(64);
const csrf = await digest('atlas-csrf:' + token);
const tokenHash = await digest(token);
const sha = 'a'.repeat(40);

function catalog({ mainCount = 15 } = {}) {
  return {
    decks: { Blood: Array.from({ length: mainCount }, (_, i) => ({
      path: `Blood/${i}.png`, name: `Card ${i}`, rarity: ['Common', 'Peculiar', 'Exceptional', 'Ingenious'][i % 4],
    })) },
    resources: [
      { path: 'Resource/Common.png', name: 'Common Corpse', rarity: 'Common', resourceType: 'common' },
      { path: 'Resource/Peculiar.png', name: 'Peculiar Corpse', rarity: 'Peculiar', resourceType: 'peculiar' },
    ],
  };
}

function fixture(mode = 'pack', count = 3, mainCount = 15) {
  const sql = new DatabaseSync(':memory:');
  for (const file of ['0001_catalog.sql', '0002_accounts.sql', '0005_events.sql', '0006_event_receipts.sql']) {
    sql.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const prepare = (query, values = []) => ({
    bind: (...args) => prepare(query, args),
    first: async () => sql.prepare(query).get(...values) ?? null,
    all: async () => ({ results: sql.prepare(query).all(...values) }),
    run: async () => {
      const result = sql.prepare(query).run(...values);
      return { meta: { changes: result.changes } };
    },
  });
  const DB = { prepare, batch: statements => Promise.all(statements.map(statement => statement.run())) };
  const settings = JSON.stringify({ title: 'Test event', pack_count: count, deck_reveal_policy: 'after_event' });
  sql.prepare('INSERT INTO users(id, discord_id, display_name) VALUES (?, ?, ?)').run(userId, '123456789012345678', 'Player');
  sql.prepare('INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?, ?, unixepoch()+600)').run(tokenHash, userId);
  sql.prepare('INSERT INTO catalog_versions(sha, catalog) VALUES (?, ?)').run(sha, JSON.stringify(catalog({ mainCount })));
  sql.prepare(`INSERT INTO events(id, admin_id, mode, settings, catalog_sha, rules_version, status, build_deadline)
    VALUES (?, ?, ?, ?, ?, 'atlas-deck-v1', 'building', unixepoch()+3600)`)
    .run(eventId, userId, mode, settings, sha);
  sql.prepare("INSERT INTO entrants(event_id,user_id,status,public_name) VALUES (?,?,'checked_in','Player')").run(eventId, userId);
  return { sql, env: { DB, APP_ORIGIN: origin, RECEIPT_TOKEN_KEY: 'fixture-receipt-key-that-is-long-enough-32' }, headers: { Cookie: `__Host-atlas-session=${token}`, Origin: origin, 'X-Atlas-CSRF': csrf } };
}

function request(urlPath, method, headers, body) {
  return new Request(origin + urlPath, { method, headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}) });
}

async function route(f, path, method, body) {
  const url = new URL(path, origin);
  return eventDecksRoute(request(path, method, f.headers, body), f.env, url);
}

test('Limited allocation is durable, hidden until opened, and duplicate opens return the same granted pack', async () => {
  const f = await fixture();
  const prepared = await route(f, `/api/events/${eventId}/packs`, 'POST', {});
  const allocation = await prepared.json();
  assert.equal(allocation.packCount, 3);
  assert.equal(allocation.packsOpened, 0);
  assert.deepEqual(allocation.inventory, {});
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM allocations').get().n, 1);

  await assert.rejects(route(f, `/api/events/${eventId}/packs/1/open`, 'POST', {}), { status: 409 });
  const [first, simultaneous] = await Promise.all([
    route(f, `/api/events/${eventId}/packs/0/open`, 'POST', {}),
    route(f, `/api/events/${eventId}/packs/0/open`, 'POST', {}),
  ]);
  const firstBody = await first.json();
  assert.deepEqual(await simultaneous.json(), firstBody);
  assert.equal(firstBody.index, 0);
  assert.equal(firstBody.openedCount, 1);
  assert.equal(Object.values(firstBody.inventory).reduce((sum, value) => sum + value, 0), firstBody.pack.length);
  const repeated = await route(f, `/api/events/${eventId}/packs/0/open`, 'POST', {});
  assert.deepEqual(await repeated.json(), firstBody);
  assert.equal(f.sql.prepare('SELECT opened_count FROM allocations').get().opened_count, 1);

  const details = await eventDeckEntrantData(eventId, userId, f.env, 'pack');
  assert.equal(details.entrant.packsOpened, 1);
  assert.deepEqual(details.entrant.inventory, firstBody.inventory);
  assert.deepEqual(details.entrant.lastPack, firstBody.pack);

  // Simulate a response lost after the database committed the reveal.
  await route(f, `/api/events/${eventId}/packs/0/open`, 'POST', {});
  const afterLostResponse = await route(f, `/api/events/${eventId}/packs/0/open`, 'POST', {});
  assert.deepEqual(await afterLostResponse.json(), firstBody);
  assert.equal(f.sql.prepare('SELECT opened_count FROM allocations').get().opened_count, 1);
});

test('submitted snapshot uses shared validation, digest receipts are repeat-safe, and revisions reject stale edits', async () => {
  const f = await fixture('normal');
  const main = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`Blood/${i}.png`, i === 13 ? 1 : 3]));
  const resource = { 'Resource/Common.png': 20 };
  const body = { expectedRevision: 0, deck: { main, resource } };
  const first = await route(f, `/api/events/${eventId}/submission`, 'PUT', body);
  assert.equal(first.status, 200);
  const result = await first.json();
  assert.equal(result.submission.revision, 1);
  assert.equal(result.receipt.digest, result.submission.digest);
  assert.match(result.receipt.verifyUrl, /^https:\/\/atlas\.shazin\.dev\/verify\/[a-f0-9]{64}$/);
  const retry = await route(f, `/api/events/${eventId}/submission`, 'PUT', body);
  assert.deepEqual(await retry.json(), result);
  assert.equal(f.sql.prepare('SELECT revision FROM submissions').get().revision, 1);

  const token = result.receipt.verifyUrl.split('/').at(-1);
  const verification = await eventDecksRoute(request(`/api/verify/${token}`, 'GET', {}), f.env, new URL(`/api/verify/${token}`, origin));
  assert.deepEqual((await verification.json()).submission, {
    revision: 1, submittedAt: result.submission.submittedAt, digest: result.submission.digest, revealed: false,
  });
  await assert.rejects(eventDecksRoute(
    request(`/api/verify/${'f'.repeat(64)}`, 'GET', {}), f.env, new URL(`/api/verify/${'f'.repeat(64)}`, origin),
  ), { status: 404 });
  f.sql.prepare("UPDATE events SET status='completed' WHERE id=?").run(eventId);
  const revealed = await eventDecksRoute(request(`/api/verify/${token}`, 'GET', {}), f.env, new URL(`/api/verify/${token}`, origin));
  const publicRecord = await revealed.json();
  assert.equal(publicRecord.entrant.name, 'Player');
  assert.deepEqual(publicRecord.submission.deck, result.submission.deck);
  assert.equal(publicRecord.submission.revealed, true);

  const changed = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`Blood/${i}.png`, i < 2 ? 2 : 3]));
  await assert.rejects(route(f, `/api/events/${eventId}/submission`, 'PUT', { ...body, deck: { main: changed, resource } }), { status: 409 });
});

test('a submission that loses the race to event lock is not committed', async () => {
  const f = await fixture('normal');
  const main = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`Blood/${i}.png`, i === 13 ? 1 : 3]));
  const body = { expectedRevision: 0, deck: { main, resource: { 'Resource/Common.png': 20 } } };
  const prepare = f.env.DB.prepare;
  f.env.DB.prepare = query => {
    const statement = prepare(query);
    if (!query.includes('INSERT INTO submissions')) return statement;
    return { bind: (...values) => {
      const bound = statement.bind(...values);
      return { first: async () => {
        f.sql.prepare("UPDATE events SET status='locked', revision=revision+1 WHERE id=?").run(eventId);
        return bound.first();
      } };
    } };
  };

  await assert.rejects(route(f, `/api/events/${eventId}/submission`, 'PUT', body), { status: 409 });
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM submissions').get().n, 0);
  assert.equal(f.sql.prepare('SELECT status FROM events WHERE id=?').get(eventId).status, 'locked');
});

test('Limited submissions trust only server-granted inventory', async () => {
  const mainCount = 100;
  const f = await fixture('pack', 6, mainCount);
  await route(f, `/api/events/${eventId}/packs`, 'POST', {});
  let inventory = {};
  for (let index = 0; index < 6; index++) {
    const opened = await route(f, `/api/events/${eventId}/packs/${index}/open`, 'POST', {});
    inventory = (await opened.json()).inventory;
  }
  const main = {};
  let remaining = 25;
  for (const [path, count] of Object.entries(inventory).filter(([path]) => path.startsWith('Blood/'))) {
    const used = Math.min(count, remaining);
    if (used) main[path] = used;
    remaining -= used;
    if (!remaining) break;
  }
  assert.equal(remaining, 0);
  const unowned = Array.from({ length: mainCount }, (_, i) => `Blood/${i}.png`).find(path => !inventory[path]);
  assert.ok(unowned);
  const originalPath = Object.keys(main)[0];
  if (main[originalPath] === 1) delete main[originalPath];
  else main[originalPath]--;
  main[unowned] = 1;
  const body = { expectedRevision: 0, inventory: { [unowned]: 99 }, deck: { main, resource: { 'Resource/Common.png': 10 } } };
  const rejected = await route(f, `/api/events/${eventId}/submission`, 'PUT', body);
  assert.equal(rejected.status, 422);
  assert.ok((await rejected.json()).errors.some(error => error.code === 'ownership_limit' && error.path === unowned));
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM submissions').get().n, 0);

  main[originalPath] = (main[originalPath] || 0) + 1;
  delete main[unowned];
  const accepted = await route(f, `/api/events/${eventId}/submission`, 'PUT', {
    expectedRevision: 0, inventory: { [unowned]: 99 }, deck: { main, resource: { 'Resource/Common.png': 10 } },
  });
  assert.equal(accepted.status, 200);
});

test('withdrawn players cannot open packs and pack content stays immutable', async () => {
  const f = await fixture();
  await route(f, `/api/events/${eventId}/packs`, 'POST', {});
  f.sql.prepare("UPDATE entrants SET status='withdrawn' WHERE event_id=?").run(eventId);
  await assert.rejects(route(f, `/api/events/${eventId}/packs/0/open`, 'POST', {}), { status: 403 });
  assert.throws(() => f.sql.prepare('UPDATE allocations SET ordered_packs=?').run('[]'), /immutable/);
});
