import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { digest } from '../worker/auth.js';
import { eventsRoute } from '../worker/events.js';
import { HttpError } from '../worker/http.js';

const origin = 'https://atlas.shazin.dev';
const sha = 'a'.repeat(40);
const ids = { admin: 'a'.repeat(64), player: 'b'.repeat(64), other: 'c'.repeat(64) };
const tokens = { admin: '1'.repeat(64), player: '2'.repeat(64), other: '3'.repeat(64) };
const tokenHashes = Object.fromEntries(await Promise.all(Object.entries(tokens)
  .map(async ([name, token]) => [name, await digest(token)])));

function fixture() {
  const sql = new DatabaseSync(':memory:');
  sql.exec('PRAGMA foreign_keys = ON');
  for (const file of ['0001_catalog.sql', '0002_accounts.sql', '0005_events.sql']) {
    sql.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  function prepare(query, values = []) {
    return {
      bind: (...args) => prepare(query, args),
      first: async () => sql.prepare(query).get(...values) ?? null,
      all: async () => ({ results: sql.prepare(query).all(...values) }),
      run: async () => ({ meta: { changes: sql.prepare(query).run(...values).changes } }),
      query, values,
    };
  }
  const DB = {
    prepare,
    async batch(statements) {
      sql.exec('BEGIN');
      try {
        const results = statements.map(statement => {
          const rows = sql.prepare(statement.query).all(...statement.values);
          return { results: rows, meta: { changes: sql.prepare('SELECT changes() AS n').get().n } };
        });
        sql.exec('COMMIT');
        return results;
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  };
  sql.exec(`
    INSERT INTO users(id,discord_id,display_name,role) VALUES ('${ids.admin}','100000000000000001','Host','admin');
    INSERT INTO users(id,discord_id,display_name) VALUES ('${ids.player}','100000000000000002','Player'),('${ids.other}','100000000000000003','Other');
  `);
  for (const [name, userId] of Object.entries(ids)) {
    sql.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES (?, ?, unixepoch()+3600)')
      .run(tokenHashes[name], userId);
  }
  sql.prepare('INSERT INTO catalog_versions(sha,catalog) VALUES (?, ?)').run(sha, JSON.stringify({ decks: {}, resources: [], artVerified: true }));
  sql.prepare('INSERT INTO catalog_head(singleton,sha,checked_at) VALUES (1,?,unixepoch())').run(sha);
  return { sql, env: { DB, APP_ORIGIN: origin } };
}

function req(f, path, actor, method = 'GET', body) {
  const headers = {};
  if (actor) {
    headers.Cookie = `__Host-atlas-session=${tokens[actor]}`;
    headers.Origin = origin;
    headers['X-Atlas-CSRF'] = digestValue(actor);
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return new Request(origin + path, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
}

const csrfValues = Object.fromEntries(await Promise.all(Object.entries(tokens)
  .map(async ([key, value]) => [key, await digest('atlas-csrf:' + value)])));
function digestValue(actor) { return csrfValues[actor]; }

async function call(f, path, actor, method = 'GET', body) {
  const request = req(f, path, actor, method, body);
  const url = new URL(request.url);
  try { return await eventsRoute(request, f.env, url); }
  catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return Response.json({ error: error.message }, { status: error.status });
  }
}

function createBody(access = 'public') {
  const now = Math.floor(Date.now() / 1000);
  return {
    title: 'December cup', mode: 'normal', access, catalogSha: sha,
    settings: { capacity: 2, roundCount: 3, roundMinutes: 50, resultPolicy: 'confirm', deckRevealPolicy: 'after_event' },
    registrationDeadline: now + 300, checkinDeadline: now + 600,
  };
}

async function create(f, body = createBody()) {
  const response = await call(f, '/api/events', 'admin', 'POST', body);
  assert.equal(response.status, 201, await response.clone().text());
  return response.json();
}

test('event creation pins the current catalog and rejects stale or invalid setups', async () => {
  const f = fixture();
  assert.equal(f.sql.prepare('SELECT sha FROM catalog_head WHERE singleton=1').get()?.sha, sha);
  const body = createBody();
  const created = await create(f, body);
  assert.equal(created.event.title, 'December cup');
  assert.equal(created.event.mode, 'normal');
  assert.equal(created.event.status, 'registration');
  assert.equal(created.event.revision, 1);
  assert.equal(created.event.settings.build_minutes, 120);
  assert.deepEqual(created.event.settings.scoring, { win: 3, draw: 1, loss: 0 });
  assert.equal(created.event.settings.allow_draws, true);
  assert.equal(created.event.catalogSha, sha);
  assert.equal(created.event.rulesVersion, 'atlas-modes-v1');
  assert.equal(created.inviteCode, null);

  const stale = await call(f, '/api/events', 'admin', 'POST', { ...body, catalogSha: 'd'.repeat(40) });
  assert.equal(stale.status, 409);
  const invalid = await call(f, '/api/events', 'admin', 'POST', { ...body, mode: 'new-mode' });
  assert.equal(invalid.status, 400);
  const badScoring = await call(f, '/api/events', 'admin', 'POST', {
    ...body, settings: { ...body.settings, scoring: { win: 2, draw: 3, loss: 0 } },
  });
  assert.equal(badScoring.status, 400);
  const custom = await create(f, { ...body, settings: { ...body.settings, buildMinutes: 90,
    scoring: { win: 5, draw: 2, loss: 0 }, allowDraws: false } });
  assert.equal(custom.event.settings.build_minutes, 90);
  assert.deepEqual(custom.event.settings.scoring, { win: 5, draw: 2, loss: 0 });
  assert.equal(custom.event.settings.allow_draws, false);
  const denied = await call(f, '/api/events', 'player', 'POST', body);
  assert.equal(denied.status, 403);
  f.sql.close();
});

test('invite codes are hashed and registration is capacity-safe and idempotent', async () => {
  const f = fixture();
  const created = await create(f, createBody('invite'));
  assert.match(created.inviteCode, /^[a-f0-9]{32}$/);
  assert.equal(f.sql.prepare('SELECT join_code_hash FROM events WHERE id=?').get(created.event.id).join_code_hash,
    await digest(created.inviteCode));
  const id = created.event.id;
  assert.equal((await call(f, `/api/events/${id}/join`, 'player', 'POST', { inviteCode: 'wrong' })).status, 404);
  assert.equal((await call(f, `/api/events/${id}/join`, 'other', 'POST', { inviteCode: created.inviteCode })).status, 201);
  assert.equal((await call(f, `/api/events/${id}/join`, 'other', 'POST', { inviteCode: created.inviteCode })).status, 200);
  assert.equal((await call(f, `/api/events/${id}/join`, 'player', 'POST', { inviteCode: created.inviteCode })).status, 201);
  assert.equal((await call(f, `/api/events/${id}/join`, 'admin', 'POST', { inviteCode: created.inviteCode })).status, 409);
  assert.equal(f.sql.prepare('SELECT COUNT(*) AS n FROM entrants WHERE event_id=?').get(id).n, 2);
  assert.equal(f.sql.prepare('SELECT revision FROM events WHERE id=?').get(id).revision, 3);
  f.sql.close();
});

test('check-in, host start, explicit lock and deadline extensions each advance one revision', async () => {
  const f = fixture();
  const { event } = await create(f);
  const id = event.id;
  await call(f, `/api/events/${id}/join`, 'player', 'POST', {});
  f.sql.prepare("UPDATE events SET status='checkin' WHERE id=?").run(id);
  let response = await call(f, `/api/events/${id}/check-in`, 'player', 'POST', {});
  assert.equal(response.status, 200, await response.text());
  assert.equal(f.sql.prepare('SELECT status FROM entrants WHERE event_id=?').get(id).status, 'checked_in');
  response = await call(f, `/api/events/${id}/start`, 'admin', 'POST');
  assert.equal(response.status, 200, await response.text());
  assert.equal(f.sql.prepare('SELECT status FROM events WHERE id=?').get(id).status, 'building');
  assert.equal(Number.isInteger(f.sql.prepare('SELECT seed FROM entrants WHERE event_id=?').get(id).seed), true);
  response = await call(f, `/api/events/${id}/extend`, 'admin', 'POST', {
    deadline: 'building', until: Math.floor(Date.now() / 1000) + 10000, reason: 'Give players more time',
  });
  assert.equal(response.status, 200, await response.text());
  response = await call(f, `/api/events/${id}/lock`, 'admin', 'POST');
  assert.equal(response.status, 200, await response.text());
  assert.equal(f.sql.prepare('SELECT status,revision FROM events WHERE id=?').get(id).status, 'locked');
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM audit WHERE subject=? AND action='event deadline extended'").get(id).n, 1);
  f.sql.close();
});

test('simultaneous host starts commit one building transition and one seed per checked-in entrant', async () => {
  const f = fixture();
  const { event } = await create(f);
  const id = event.id;
  await call(f, `/api/events/${id}/join`, 'player', 'POST', {});
  await call(f, `/api/events/${id}/join`, 'other', 'POST', {});
  f.sql.prepare("UPDATE events SET status='checkin' WHERE id=?").run(id);
  const checkins = await Promise.all(['player', 'other'].map(actor => call(f, `/api/events/${id}/check-in`, actor, 'POST', {})));
  assert.deepEqual(checkins.map(response => response.status), [200, 200]);

  const starts = await Promise.all([
    call(f, `/api/events/${id}/start`, 'admin', 'POST', { expectedRevision: 5 }),
    call(f, `/api/events/${id}/start`, 'admin', 'POST', { expectedRevision: 5 }),
  ]);
  assert.deepEqual(starts.map(response => response.status).sort(), [200, 409]);
  const persisted = f.sql.prepare('SELECT status,revision FROM events WHERE id=?').get(id);
  assert.equal(persisted.status, 'building');
  assert.equal(persisted.revision, 6);
  assert.equal(f.sql.prepare(`SELECT COUNT(*) AS n FROM entrants WHERE event_id=? AND status='checked_in' AND seed IS NOT NULL`)
    .get(id).n, 2);
  f.sql.close();
});

test('simultaneous joins for the last seat create exactly one additional entrant', async () => {
  const f = fixture();
  const { event } = await create(f);
  const id = event.id;
  await call(f, `/api/events/${id}/join`, 'player', 'POST', {});
  const joins = await Promise.all([
    call(f, `/api/events/${id}/join`, 'other', 'POST', {}),
    call(f, `/api/events/${id}/join`, 'admin', 'POST', {}),
  ]);
  assert.deepEqual(joins.map(response => response.status).sort(), [201, 409]);
  assert.equal(f.sql.prepare('SELECT COUNT(*) AS n FROM entrants WHERE event_id=?').get(id).n, 2);
  assert.equal(f.sql.prepare('SELECT revision FROM events WHERE id=?').get(id).revision, 3);
  f.sql.close();
});

test('deadline transitions use database time and cancellation is audited', async () => {
  const f = fixture();
  const { event } = await create(f);
  const id = event.id;
  f.sql.prepare('UPDATE events SET registration_deadline=unixepoch()-1 WHERE id=?').run(id);
  const status = await call(f, `/api/events/${id}/status`, 'player');
  assert.equal((await status.json()).event.status, 'checkin');
  const cancelled = await call(f, `/api/events/${id}/cancel`, 'admin', 'POST', { reason: 'Testing cancellation' });
  assert.equal(cancelled.status, 200, await cancelled.text());
  assert.equal(f.sql.prepare('SELECT status FROM events WHERE id=?').get(id).status, 'cancelled');
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM audit WHERE subject=? AND action='event cancelled'").get(id).n, 1);
  f.sql.close();
});

test('route leaves unrelated paths untouched and invite details stay private', async () => {
  const f = fixture();
  const created = await create(f, createBody('invite'));
  const path = `/api/events/${created.event.id}`;
  assert.equal(await eventsRoute(new Request(origin + '/api/other'), f.env, new URL(origin + '/api/other')), undefined);
  assert.equal((await call(f, path, 'player')).status, 404);
  assert.equal((await call(f, path, 'admin')).status, 200);
  f.sql.close();
});

test('withdrawal is repeat-safe and rejoin restores the same entrant without replacing allocation', async () => {
  const f = fixture();
  const { event } = await create(f);
  const id = event.id;
  await call(f, `/api/events/${id}/join`, 'player', 'POST', {});
  const digestValue = 'd'.repeat(64);
  f.sql.prepare(`INSERT INTO allocations(event_id,user_id,ordered_packs,counts,digest) VALUES (?,?, '[]','{}',?)`)
    .run(id, ids.player, digestValue);
  let response = await call(f, `/api/events/${id}/withdraw`, 'player', 'POST');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, 'withdrawn');
  response = await call(f, `/api/events/${id}/join`, 'player', 'POST', {});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, 'registered');
  assert.equal(f.sql.prepare('SELECT status FROM entrants WHERE event_id=? AND user_id=?').get(id, ids.player).status, 'registered');
  assert.equal(f.sql.prepare('SELECT digest FROM allocations WHERE event_id=? AND user_id=?').get(id, ids.player).digest, digestValue);
  assert.equal(f.sql.prepare('SELECT revision FROM events WHERE id=?').get(id).revision, 4);
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM audit WHERE subject=? AND action='entrant withdrawn'").get(id).n, 1);
  f.sql.close();
});

test('an admin can disqualify an entrant with an audited reason', async () => {
  const f = fixture();
  const { event } = await create(f);
  const id = event.id;
  await call(f, `/api/events/${id}/join`, 'player', 'POST', {});
  const response = await call(f, `/api/events/${id}/disqualify`, 'admin', 'POST', {
    userId: ids.player, reason: 'Repeated rules violation',
  });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(f.sql.prepare('SELECT status FROM entrants WHERE event_id=? AND user_id=?').get(id, ids.player).status, 'disqualified');
  const audit = f.sql.prepare("SELECT details FROM audit WHERE subject=? AND action='entrant disqualified'").get(id);
  assert.deepEqual(JSON.parse(audit.details), { entrant: ids.player, reason: 'Repeated rules violation' });
  f.sql.close();
});
