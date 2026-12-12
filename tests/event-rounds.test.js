import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resultFromReports } from '../worker/event-rounds.js';
import { digest } from '../worker/auth.js';
import { eventRoundsRoute } from '../worker/event-rounds.js';

const origin = 'https://atlas.shazin.dev';
const eventId = 'e'.repeat(64);
const adminToken = 'a'.repeat(64);
const playerTokens = ['b'.repeat(64), 'c'.repeat(64), 'd'.repeat(64), 'f'.repeat(64)];

async function fixture(playerCount = 3, allowDraws = true) {
  const sql = new DatabaseSync(':memory:');
  for (const file of ['0001_catalog.sql', '0002_accounts.sql', '0005_events.sql']) {
    sql.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const prepare = (query, values = []) => ({
    bind: (...args) => prepare(query, args),
    first: async () => sql.prepare(query).get(...values) ?? null,
    all: async () => ({ results: sql.prepare(query).all(...values) }),
    run: async () => ({ meta: { changes: sql.prepare(query).run(...values).changes } }),
  });
  let batchTail = Promise.resolve();
  const DB = { prepare, batch: async statements => {
    const previous = batchTail;
    let release;
    batchTail = new Promise(resolve => { release = resolve; });
    await previous;
    try {
      sql.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sql.exec('COMMIT');
        return results;
      } catch (error) { sql.exec('ROLLBACK'); throw error; }
    } finally { release(); }
  } };
  const ids = ['admin', ...Array.from({ length: playerCount }, (_, i) => `player${i + 1}`)];
  const tokens = [adminToken, ...playerTokens.slice(0, playerCount)];
  for (let i = 0; i < ids.length; i++) {
    sql.prepare('INSERT INTO users(id,discord_id,display_name,role) VALUES (?,?,?,?)')
      .run(ids[i], String(i + 1), ids[i], i === 0 ? 'admin' : 'user');
    sql.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES (?,?,unixepoch()+3600)')
      .run(await digest(tokens[i]), ids[i]);
  }
  sql.prepare('INSERT INTO catalog_versions(sha,catalog) VALUES (?,?)').run('f'.repeat(40), '{}');
  sql.prepare(`INSERT INTO events(id,admin_id,mode,settings,catalog_sha,rules_version,status)
    VALUES (?,?,'normal',?,?,?,'locked')`)
    .run(eventId, 'admin', JSON.stringify({ title: 'Round test', access: 'public', round_count: 1,
      round_minutes: 50, result_policy: 'confirm', allow_draws: allowDraws,
      scoring: { win: 3, draw: 1, loss: 0 } }), 'f'.repeat(40), 'rules-v1');
  for (let i = 1; i < ids.length; i++) {
    sql.prepare(`INSERT INTO entrants(event_id,user_id,status,public_name,seed)
      VALUES (?,?,'checked_in',?,?)`).run(eventId, ids[i], `Player ${i}`, i);
  }
  return { sql, DB, ids, tokens, env: { DB, APP_ORIGIN: origin } };
}

function routeRequest(path, token, method = 'GET', body) {
  const headers = { Cookie: `__Host-atlas-session=${token}` };
  if (body !== undefined) Object.assign(headers, { Origin: origin, 'X-Atlas-CSRF': digest('atlas-csrf:' + token), 'Content-Type': 'application/json' });
  return new Request(origin + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

async function call(f, path, token, method = 'GET', body) {
  const request = routeRequest(path, token, method, body);
  // Session CSRF verification hashes the token asynchronously before the request is built.
  const csrf = await digest('atlas-csrf:' + token);
  if (body !== undefined) request.headers.set('X-Atlas-CSRF', csrf);
  return eventRoundsRoute(request, f.env, new URL(request.url));
}

const opKey = n => `round-test-${n}-request`;

test('matching player reports finalize the same outcome', () => {
  assert.equal(resultFromReports('win', 'loss'), 'winner1');
  assert.equal(resultFromReports('loss', 'win'), 'winner2');
  assert.equal(resultFromReports('draw', 'draw'), 'draw');
});

test('incomplete reports stay open and disagreements become disputes', () => {
  assert.equal(resultFromReports('win', null), null);
  assert.equal(resultFromReports('loss', 'loss'), 'disputed');
  assert.equal(resultFromReports('draw', 'win'), 'disputed');
});

test('pairs once, reports from both seats, records a bye, and finishes from stored results', async () => {
  const f = await fixture(3);
  const path = `/api/events/${eventId}/rounds`;
  const paired = await call(f, path, adminToken, 'POST', { expectedRevision: 1, idempotencyKey: opKey(1) });
  assert.equal(paired.status, 200);
  const pairedBody = await paired.json();
  assert.equal(pairedBody.rounds[0].matches.length, 2);
  assert.equal(pairedBody.rounds[0].matches.filter(match => match.status === 'bye').length, 1);
  assert.equal(pairedBody.revision, 2);
  const replay = await call(f, path, adminToken, 'POST', { expectedRevision: 1, idempotencyKey: opKey(1) });
  assert.deepEqual(await replay.json(), pairedBody);

  const played = pairedBody.rounds[0].matches.find(match => match.player2);
  const winner = f.tokens[f.ids.indexOf(played.player1.id)];
  const loser = f.tokens[f.ids.indexOf(played.player2.id)];
  const reportPath = `/api/events/${eventId}/matches/1/${played.number}/report`;
  let response = await call(f, reportPath, winner, 'POST', {
    expectedRevision: 2, matchRevision: 1, idempotencyKey: opKey(2), result: 'win',
  });
  assert.equal(response.status, 200);
  response = await call(f, reportPath, loser, 'POST', {
    expectedRevision: 3, matchRevision: 2, idempotencyKey: opKey(3), result: 'loss',
  });
  assert.equal(response.status, 200);
  const finalRound = await response.json();
  assert.equal(finalRound.rounds[0].status, 'complete');
  assert.equal(finalRound.rounds[0].matches.find(match => match.number === played.number).result, 'winner1');
  const standings = await (await call(f, `/api/events/${eventId}/standings`, adminToken)).json();
  assert.deepEqual(standings.standings.map(row => row.matchPoints), [3, 3, 0]);
  const finished = await call(f, `/api/events/${eventId}/finish`, adminToken, 'POST', {
    expectedRevision: 4, idempotencyKey: opKey(4),
  });
  assert.equal(finished.status, 200);
  assert.equal((await finished.json()).status, 'completed');
  const exported = await call(f, `/api/events/${eventId}/export.json`, adminToken);
  const exportData = await exported.json();
  assert.equal(exportData.event.mode, 'normal');
  assert.ok(exportData.standings.every(row => !('id' in row)));
  assert.ok(exportData.matches.every(row => !('player1Id' in row) && !('player2Id' in row)));
  const csv = await call(f, `/api/events/${eventId}/export.csv`, adminToken);
  assert.match(await csv.text(), /^"Round","Table","Player 1"/);
  f.sql.close();
});

test('simultaneous host pair clicks at one revision create only one round', async () => {
  const f = await fixture(4);
  const path = `/api/events/${eventId}/rounds`;
  const outcomes = await Promise.allSettled([
    call(f, path, adminToken, 'POST', { expectedRevision: 1, idempotencyKey: opKey(13) }),
    call(f, path, adminToken, 'POST', { expectedRevision: 1, idempotencyKey: opKey(14) }),
  ]);
  const successes = outcomes.filter(outcome => outcome.status === 'fulfilled');
  const conflicts = outcomes.filter(outcome => outcome.status === 'rejected' && outcome.reason?.status === 409);
  assert.equal(successes.length, 1);
  assert.equal(conflicts.length, 1);
  assert.equal(f.sql.prepare('SELECT COUNT(*) AS n FROM rounds WHERE event_id=?').get(eventId).n, 1);
  assert.equal(f.sql.prepare('SELECT COUNT(*) AS n FROM round_seats WHERE event_id=?').get(eventId).n, 4);
  f.sql.close();
});

test('disagreements stay disputed until an audited admin resolution', async () => {
  const f = await fixture(2);
  const pair = await call(f, `/api/events/${eventId}/rounds`, adminToken, 'POST', { expectedRevision: 1, idempotencyKey: opKey(5) });
  const matched = (await pair.json()).rounds[0].matches[0];
  const firstToken = f.tokens[f.ids.indexOf(matched.player1.id)];
  const secondToken = f.tokens[f.ids.indexOf(matched.player2.id)];
  let response = await call(f, `/api/events/${eventId}/matches/1/1/report`, firstToken, 'POST', {
    expectedRevision: 2, matchRevision: 1, idempotencyKey: opKey(6), result: 'win',
  });
  assert.equal(response.status, 200);
  response = await call(f, `/api/events/${eventId}/matches/1/1/report`, secondToken, 'POST', {
    expectedRevision: 3, matchRevision: 2, idempotencyKey: opKey(7), result: 'win',
  });
  assert.equal(response.status, 200);
  let data = await response.json();
  assert.equal(data.rounds[0].matches[0].status, 'disputed');
  assert.equal(data.rounds[0].status, 'open');
  response = await call(f, `/api/events/${eventId}/matches/1/1/resolve`, adminToken, 'POST', {
    expectedRevision: 4, matchRevision: 3, idempotencyKey: opKey(8), result: 'winner1',
    reason: 'Both players confirmed after review.', acknowledgeLaterRounds: false,
  });
  assert.equal(response.status, 200);
  data = await response.json();
  assert.equal(data.rounds[0].matches[0].status, 'final');
  assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM audit WHERE action='match resolution'").get().n, 1);
  f.sql.close();
});

test('admin extends only the active round, reopening expired unresolved matches and preserving reports/disputes', async () => {
  const f = await fixture(4);
  const paired = await call(f, `/api/events/${eventId}/rounds`, adminToken, 'POST', {
    expectedRevision: 1, idempotencyKey: opKey(9),
  });
  assert.equal(paired.status, 200);
  f.sql.prepare(`UPDATE rounds SET deadline=unixepoch()-60 WHERE event_id=? AND round_number=1`).run(eventId);
  f.sql.prepare(`UPDATE matches SET status='expired',deadline=unixepoch()-60 WHERE event_id=? AND round_number=1 AND match_number=1`)
    .run(eventId);
  f.sql.prepare(`UPDATE matches SET status='disputed',deadline=unixepoch()-60 WHERE event_id=? AND round_number=1 AND match_number=2`)
    .run(eventId);
  const seats = f.sql.prepare(`SELECT user_id,seat FROM round_seats WHERE event_id=? AND round_number=1 AND match_number=1 ORDER BY seat`)
    .all(eventId);
  f.sql.prepare(`INSERT INTO match_reports(event_id,round_number,match_number,user_id,result) VALUES (?,1,1,?,'win')`)
    .run(eventId, seats[0].user_id);
  const disputedSeats = f.sql.prepare(`SELECT user_id,seat FROM round_seats WHERE event_id=? AND round_number=1 AND match_number=2 ORDER BY seat`)
    .all(eventId);
  f.sql.prepare(`INSERT INTO match_reports(event_id,round_number,match_number,user_id,result) VALUES (?,1,2,?,'win'),(?,1,2,?,'win')`)
    .run(eventId, disputedSeats[0].user_id, eventId, disputedSeats[1].user_id);
  const extension = await call(f, `/api/events/${eventId}/rounds/1/extend`, adminToken, 'POST', {
    expectedRevision: 2, roundRevision: 1, idempotencyKey: opKey(10), minutes: 30,
    reason: 'Several players lost connectivity.',
  });
  assert.equal(extension.status, 200);
  const data = await extension.json();
  assert.equal(data.revision, 3);
  assert.ok(data.rounds[0].deadline > Math.floor(Date.now() / 1000));
  assert.equal(data.rounds[0].revision, 2);
  assert.equal(data.rounds[0].matches[0].status, 'pending');
  assert.equal(data.rounds[0].matches[1].status, 'disputed');
  assert.equal(f.sql.prepare('SELECT COUNT(*) AS n FROM match_reports WHERE event_id=?').get(eventId).n, 3);
  const replay = await call(f, `/api/events/${eventId}/rounds/1/extend`, adminToken, 'POST', {
    expectedRevision: 2, roundRevision: 1, idempotencyKey: opKey(10), minutes: 30,
    reason: 'Several players lost connectivity.',
  });
  assert.deepEqual(await replay.json(), data);
  const audit = f.sql.prepare("SELECT details FROM audit WHERE action='round deadline extension'").get();
  assert.equal(JSON.parse(audit.details).reason, 'Several players lost connectivity.');
  f.sql.close();
});

test('events that disallow draws reject player draw reports', async () => {
  const f = await fixture(2, false);
  const paired = await call(f, `/api/events/${eventId}/rounds`, adminToken, 'POST', {
    expectedRevision: 1, idempotencyKey: opKey(11),
  });
  const match = (await paired.json()).rounds[0].matches[0];
  const playerToken = f.tokens[f.ids.indexOf(match.player1.id)];
  await assert.rejects(call(f, `/api/events/${eventId}/matches/1/1/report`, playerToken, 'POST', {
    expectedRevision: 2, matchRevision: 1, idempotencyKey: opKey(12), result: 'draw',
  }), { status: 400 });
  assert.equal(f.sql.prepare('SELECT COUNT(*) AS n FROM match_reports').get().n, 0);
  f.sql.close();
});
