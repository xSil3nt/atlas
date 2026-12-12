import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wrangler = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const fallbackSha = 'e2c29006804f8e2664e7c96b2427705871beb371';
const fixtureCatalogPath = join(root, '.atlas-catalog', fallbackSha, 'catalog-fallback.json');
const port = 8793;
const origin = `http://127.0.0.1:${port}`;
const receiptKey = 'atlas-local-rehearsal-receipt-key-only-2026';
const persistence = mkdtempSync(join(root, '.wrangler', `event-rehearsal-${process.pid}-`));
const fixtureDir = join(persistence, 'fixtures');
mkdirSync(fixtureDir, { recursive: true });
const serverLog = [];
let server;

function sha256(value) { return createHash('sha256').update(value).digest('hex'); }
function cli(args, label) {
  const result = spawnSync(process.execPath, [wrangler, ...args], {
    cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error(`${label} failed (exit ${result.status}).\n${result.stdout}\n${result.stderr}`);
  }
  return result.stdout;
}

function sqlValue(value) { return `'${String(value).replaceAll("'", "''")}'`; }

async function waitForWorker() {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error(`Wrangler exited early.\n${serverLog.join('')}`);
    try {
      const response = await fetch(`${origin}/api/events`);
      if (response.ok) return;
    } catch { /* server is still starting */ }
    await new Promise(resolveWait => setTimeout(resolveWait, 300));
  }
  throw new Error(`Local Worker did not become ready.\n${serverLog.join('')}`);
}

function startWorker() {
  server = spawn(process.execPath, [wrangler, 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port),
    '--persist-to', persistence, '--var', `APP_ORIGIN:${origin}`, '--var', `RECEIPT_TOKEN_KEY:${receiptKey}`,
    '--show-interactive-dev-session=false', '--log-level', 'error'], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', data => serverLog.push(data.toString()));
  server.stderr.on('data', data => serverLog.push(data.toString()));
}

async function stopWorker() {
  if (server && server.exitCode === null) {
    server.kill();
    await Promise.race([
      new Promise(resolveExit => server.once('close', resolveExit)),
      new Promise(resolveTimeout => setTimeout(resolveTimeout, 10_000)),
    ]);
  }
}

function observeStatement(statement, query, usage) {
  return new Proxy(statement, {
    get(target, property) {
      if (property === 'bind') return (...args) => observeStatement(target.bind(...args), query, usage);
      if (property === 'first') return async (...args) => {
        // D1 first() returns only a row, while all() includes the same query's
        // D1Result metadata. Status lookups are all one-row reads, so preserve
        // their result semantics and observe the local rows_read metadata.
        const result = await target.all(...args);
        recordUsage(query, result, usage);
        return result.results?.[0] ?? null;
      };
      if (['all', 'run', 'raw'].includes(property)) return async (...args) => {
        const result = await target[property](...args);
        recordUsage(query, result, usage);
        return result;
      };
      return Reflect.get(target, property, target);
    },
  });
}

function recordUsage(query, result, usage) {
  const meta = result?.meta;
  usage.queryCount++;
  usage.rowsReadAvailable &&= Number.isFinite(meta?.rows_read ?? meta?.rowsRead);
  usage.rowsWrittenAvailable &&= Number.isFinite(meta?.rows_written ?? meta?.rowsWritten);
  if (Number.isFinite(meta?.rows_read ?? meta?.rowsRead)) usage.rowsRead += meta.rows_read ?? meta.rowsRead;
  if (Number.isFinite(meta?.rows_written ?? meta?.rowsWritten)) usage.rowsWritten += meta.rows_written ?? meta.rowsWritten;
  usage.statements.push({ query: query.replace(/\s+/g, ' ').trim(), rowsReturned: result?.results?.length ?? 0,
    rowsRead: meta?.rows_read ?? meta?.rowsRead, rowsWritten: meta?.rows_written ?? meta?.rowsWritten });
}

async function measureStatusReads(eventId) {
  await stopWorker();
  const [{ getPlatformProxy }, workerModule] = await Promise.all([
    import('wrangler'), import('../worker/index.js'),
  ]);
  const platform = await getPlatformProxy({ configPath: join(root, 'wrangler.jsonc'),
    persist: { path: join(persistence, 'v3') }, remoteBindings: false });
  const usage = { queryCount: 0, rowsRead: 0, rowsWritten: 0,
    rowsReadAvailable: true, rowsWrittenAvailable: true, statements: [] };
  const observedDB = new Proxy(platform.env.DB, {
    get(target, property) {
      if (property === 'prepare') return query => observeStatement(target.prepare(query), query, usage);
      return Reflect.get(target, property, target);
    },
  });
  const actor = identities[1];
  const workerEnv = { ...platform.env, DB: observedDB, APP_ORIGIN: origin, RECEIPT_TOKEN_KEY: receiptKey };
  try {
    const response = await workerModule.default.fetch(new Request(`${origin}/api/events/${eventId}/status`, {
      headers: { Cookie: `atlas-session=${actor.token}` },
    }), workerEnv, platform.ctx);
    const text = await response.text();
    assert.equal(response.status, 200, `direct local status request returned ${response.status}: ${text}`);
    const body = JSON.parse(text);
    assert.equal(body.event.id, eventId);
  } finally {
    await platform.dispose();
  }
  if (usage.rowsReadAvailable && usage.rowsWrittenAvailable) {
    return `- Local D1 status observation (getPlatformProxy, isolated DB): ${usage.queryCount} statements, ${usage.rowsRead} rows read, ${usage.rowsWritten} rows written.`;
  }
  return `- Local D1 status observation: ${usage.queryCount} statements; this Wrangler local binding omitted per-query rows_read/rows_written metadata, so no D1 row-use total is claimed.`;
}

const identities = [
  { id: 'a'.repeat(64), token: '1'.repeat(64), name: 'Rehearsal Admin', role: 'admin', discord: '100000000000000001' },
  { id: 'b'.repeat(64), token: '2'.repeat(64), name: 'Rehearsal Player One', role: 'user', discord: '100000000000000002' },
  { id: 'c'.repeat(64), token: '3'.repeat(64), name: 'Rehearsal Player Two', role: 'user', discord: '100000000000000003' },
  { id: 'd'.repeat(64), token: '4'.repeat(64), name: 'Rehearsal Player Three', role: 'user', discord: '100000000000000004' },
  { id: 'e'.repeat(64), token: '5'.repeat(64), name: 'Late Rehearsal Entrant', role: 'user', discord: '100000000000000005' },
].map(user => ({ ...user, hash: sha256(user.token) }));

function headers(actor, json = true) {
  const user = identities.find(item => item.role === actor || item.name === actor || item.id === actor);
  if (!user) throw new Error(`Unknown fixture actor: ${actor}`);
  return {
    Cookie: `atlas-session=${user.token}`,
    Origin: origin,
    'X-Atlas-CSRF': sha256(`atlas-csrf:${user.token}`),
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  };
}

async function request(path, actor, method = 'GET', body) {
  const response = await fetch(origin + path, {
    method, headers: headers(actor, body !== undefined),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let payload;
  try { payload = await response.json(); }
  catch { payload = await response.text(); }
  return { response, payload };
}

function expectStatus(result, status, action) {
  assert.equal(result.response.status, status,
    `${action}: expected HTTP ${status}, got ${result.response.status}: ${JSON.stringify(result.payload)}`);
  return result.payload;
}

function buildDeck(catalog, mode, inventory = {}) {
  const mainCards = Object.values(catalog.decks).flat();
  const commonResources = catalog.resources.filter(card => card.resourceType === 'common');
  assert.ok(mainCards.length >= 14, 'catalog fixture must provide enough main cards');
  assert.ok(commonResources.length >= 2, 'catalog fixture must provide common resources');

  if (mode === 'anarchy') {
    return { main: { [mainCards[0].path]: 40 }, resource: { [commonResources[0].path]: 20 } };
  }
  if (mode === 'normal') {
    const main = Object.fromEntries(mainCards.slice(0, 14).map((card, index) => [card.path, index === 13 ? 1 : 3]));
    return { main, resource: { [commonResources[0].path]: 20 } };
  }

  const main = {};
  let remaining = 25;
  for (const card of mainCards) {
    const available = inventory[card.path] || 0;
    if (!available) continue;
    const count = Math.min(available, remaining);
    main[card.path] = count;
    remaining -= count;
    if (!remaining) break;
  }
  assert.equal(remaining, 0, 'six Limited packs should grant 25 main cards');
  return { main, resource: { [commonResources[0].path]: 10 } };
}

async function checkMode(mode, catalog) {
  const admin = identities[0];
  const players = identities.slice(1, 4);
  const lateEntrant = identities[4];
  const now = Math.floor(Date.now() / 1000);
  const create = expectStatus(await request('/api/events', 'admin', 'POST', {
    title: `Local rehearsal ${mode} ${randomUUID().slice(0, 8)}`,
    mode, access: 'public', catalogSha: fallbackSha,
    settings: { capacity: 3, roundCount: 2, roundMinutes: 20, packCount: 6,
      resultPolicy: 'confirm', deckRevealPolicy: 'after_event' },
    registrationDeadline: now + 600, checkinDeadline: now + 1200,
  }), 201, `${mode}: create event`);
  const eventId = create.event.id;
  const path = `/api/events/${eventId}`;

  // Concurrent replays for one OAuth session should remain idempotent; all three
  // distinct users are then joined concurrently against the capacity of three.
  const duplicateJoin = await Promise.all([
    request(`${path}/join`, players[0].name, 'POST', {}),
    request(`${path}/join`, players[0].name, 'POST', {}),
  ]);
  for (const result of duplicateJoin) assert.ok([200, 201].includes(result.response.status), `${mode}: duplicate join ${JSON.stringify(result.payload)}`);
  const joins = await Promise.all(players.slice(1).map(player => request(`${path}/join`, player.name, 'POST', {})));
  for (const result of joins) assert.ok([200, 201].includes(result.response.status), `${mode}: join ${JSON.stringify(result.payload)}`);
  const full = expectStatus(await request(`${path}/status`, players[0].name), 200, `${mode}: registration status`);
  assert.equal(full.event.entrantCount, 3, `${mode}: duplicate join created duplicate entries`);

  // Advance the database deadline locally so the production deadline logic
  // transitions the event; the runtime itself has no test bypass.
  cli(['d1', 'execute', 'DB', '--local', '--persist-to', persistence, '--command',
    `UPDATE events SET registration_deadline=unixepoch()-14400,checkin_deadline=unixepoch()+600 WHERE id=${sqlValue(eventId)}`, '--yes'],
  `${mode}: advance registration clock by four hours`);
  const checkin = expectStatus(await request(`${path}/status`, players[0].name), 200, `${mode}: transition to check-in`);
  assert.equal(checkin.event.status, 'checkin');
  expectStatus(await request(`${path}/join`, lateEntrant.name, 'POST', {}), 409, `${mode}: reject join four hours after registration closed`);
  const checked = await Promise.all(players.map(player => request(`${path}/check-in`, player.name, 'POST', {})));
  for (let index = 0; index < players.length; index++) {
    expectStatus(checked[index], 200, `${mode}: concurrent check in ${players[index].name}`);
  }
  const started = expectStatus(await request(`${path}/start`, 'admin', 'POST', {}), 200, `${mode}: start`);
  assert.equal(started.event.status, 'building');

  let packInventoryByPlayer = new Map();
  if (mode === 'pack') {
    for (const player of players) {
      const allocation = expectStatus(await request(`${path}/packs`, player.name, 'POST', {}), 200, `${mode}: prepare Limited packs`);
      assert.equal(allocation.packCount, 6);
      assert.deepEqual(allocation.inventory, {});
      const [firstOpen, simultaneousOpen] = await Promise.all([
        request(`${path}/packs/0/open`, player.name, 'POST', {}),
        request(`${path}/packs/0/open`, player.name, 'POST', {}),
      ]);
      const first = expectStatus(firstOpen, 200, `${mode}: open first pack`);
      const replay = expectStatus(simultaneousOpen, 200, `${mode}: concurrent pack replay`);
      assert.deepEqual(replay, first, `${mode}: concurrent pack replay differed`);
      for (let index = 1; index < 6; index++) {
        expectStatus(await request(`${path}/packs/${index}/open`, player.name, 'POST', {}), 200, `${mode}: open pack ${index + 1}`);
      }
      const finalInventory = expectStatus(await request(`${path}/packs`, player.name, 'POST', {}), 200, `${mode}: read opened inventory`);
      assert.equal(finalInventory.packsOpened, 6);
      packInventoryByPlayer.set(player.id, finalInventory.inventory);
    }
  }

  const receipts = [];
  for (const player of players) {
    const deck = buildDeck(catalog, mode, packInventoryByPlayer.get(player.id) || {});
    const saved = expectStatus(await request(`${path}/submission`, player.name, 'PUT', { expectedRevision: 0, deck }),
      200, `${mode}: submit deck for ${player.name}`);
    assert.equal(saved.submission.revision, 1);
    const token = new URL(saved.receipt.verifyUrl).pathname.split('/').at(-1);
    const hidden = expectStatus(await request(`/api/verify/${token}`, player.name), 200, `${mode}: receipt before finish`);
    assert.equal(hidden.submission.revealed, false, `${mode}: after-event receipt leaked before event completion`);
    assert.equal(hidden.submission.deck, undefined);
    receipts.push({ token, player });
  }

  cli(['d1', 'execute', 'DB', '--local', '--persist-to', persistence, '--command',
    `UPDATE events SET build_deadline=unixepoch()-14400 WHERE id=${sqlValue(eventId)}`, '--yes'], `${mode}: advance build clock by four hours`);
  const locked = expectStatus(await request(`${path}/status`, players[0].name), 200, `${mode}: auto-lock after four-hour delay`);
  assert.equal(locked.event.status, 'locked');
  const revisionBeforePairing = (await expectStatus(await request(`${path}/status`, players[0].name), 200,
    `${mode}: read locked event`)).event.revision;
  const paired = expectStatus(await request(`${path}/rounds`, 'admin', 'POST', {
    expectedRevision: revisionBeforePairing, idempotencyKey: `rehearsal-${mode}-pair`,
  }), 200, `${mode}: pair first round`);
  assert.equal(paired.rounds.length, 1);
  assert.equal(paired.rounds[0].matches.length, 2, `${mode}: three seats should yield one match and one bye`);
  assert.equal(paired.rounds[0].matches.filter(match => match.status === 'bye').length, 1,
    `${mode}: odd seat should receive exactly one bye`);
  const liveMatch = paired.rounds[0].matches.find(match => match.player1 && match.player2);
  assert.ok(liveMatch, `${mode}: paired match missing its two seats`);
  let revision = paired.revision;
  const matchPath = `${path}/matches/1/${liveMatch.number}/report`;

  // Simulate a four-hour player disconnect after the round timer expires.
  // Reopening the match requires an audited host extension; the timer itself
  // never selects a winner.
  cli(['d1', 'execute', 'DB', '--local', '--persist-to', persistence, '--command',
    `UPDATE matches SET deadline=unixepoch()-14400 WHERE event_id=${sqlValue(eventId)} AND round_number=1 AND match_number=${liveMatch.number}`,
    '--yes'], `${mode}: advance match clock by four hours`);
  const expired = expectStatus(await request(`${path}/rounds`, players[0].name), 200, `${mode}: expire round while players are away`);
  const expiredMatch = expired.rounds[0].matches.find(match => match.number === liveMatch.number);
  assert.equal(expiredMatch.status, 'expired');
  assert.equal(expiredMatch.result, null, `${mode}: expired timer must not choose a result`);
  const lateReport = await request(matchPath, liveMatch.player1.id, 'POST', {
    expectedRevision: revision, matchRevision: expiredMatch.revision,
    idempotencyKey: `rehearsal-${mode}-late-report`, result: 'win',
  });
  assert.equal(lateReport.response.status, 409, `${mode}: late reconnect should require host action`);
  const extended = expectStatus(await request(`${path}/rounds/1/extend`, 'admin', 'POST', {
    expectedRevision: revision, roundRevision: expired.rounds[0].revision,
    idempotencyKey: `rehearsal-${mode}-round-extension`, minutes: 20,
    reason: 'Reopen after the simulated four-hour disconnect.',
  }), 200, `${mode}: extend expired round`);
  revision = extended.revision;
  const reopened = extended.rounds[0].matches.find(match => match.number === liveMatch.number);
  assert.equal(reopened.status, 'pending');

  const firstReportBody = {
    expectedRevision: revision, matchRevision: reopened.revision,
    idempotencyKey: `rehearsal-${mode}-report-1`, result: 'win',
  };
  const firstReport = expectStatus(await request(matchPath, liveMatch.player1.id, 'POST', {
    ...firstReportBody,
  }), 200, `${mode}: first match report`);
  revision = firstReport.revision;
  const currentMatch = firstReport.rounds[0].matches.find(match => match.number === liveMatch.number);
  const duplicateReport = expectStatus(await request(matchPath, liveMatch.player1.id, 'POST', firstReportBody),
    200, `${mode}: duplicate report replay`);
  assert.deepEqual(duplicateReport, firstReport, `${mode}: duplicate report replay changed the saved result or revision`);
  const dispute = expectStatus(await request(matchPath, liveMatch.player2.id, 'POST', {
    expectedRevision: revision, matchRevision: currentMatch.revision,
    idempotencyKey: `rehearsal-${mode}-report-2`, result: 'win',
  }), 200, `${mode}: conflicting report`);
  const disputedMatch = dispute.rounds[0].matches.find(match => match.number === liveMatch.number);
  assert.equal(disputedMatch.status, 'disputed');
  assert.equal(disputedMatch.result, null, `${mode}: a disagreement must not select a winner`);
  const resolved = expectStatus(await request(`${path}/matches/1/${liveMatch.number}/resolve`, 'admin', 'POST', {
    expectedRevision: dispute.revision, matchRevision: disputedMatch.revision,
    idempotencyKey: `rehearsal-${mode}-resolve`, result: 'winner1',
    reason: 'Rehearsal host reviewed both reports.', acknowledgeLaterRounds: false,
  }), 200, `${mode}: audited host resolution`);
  const finalRoundOne = resolved.rounds[0];
  assert.equal(finalRoundOne.status, 'complete');
  assert.equal(finalRoundOne.matches.find(match => match.number === liveMatch.number).result, 'winner1');

  const resolutionAudit = cli(['d1', 'execute', 'DB', '--local', '--persist-to', persistence, '--command',
    `SELECT COUNT(*) AS n FROM audit WHERE subject=${sqlValue(eventId)} AND action='match resolution'`, '--json'],
  `${mode}: verify resolution audit`);
  assert.match(resolutionAudit, /"n"\s*:\s*1\b/, `${mode}: host resolution must write exactly one audit record`);

  const byeMatch = paired.rounds[0].matches.find(match => match.status === 'bye');
  assert.ok(byeMatch?.player1, `${mode}: odd seat must identify the bye entrant`);
  expectStatus(await request(`${path}/withdraw`, byeMatch.player1.id, 'POST'), 200, `${mode}: drop bye entrant before round two`);
  const afterDrop = expectStatus(await request(`${path}/status`, players[0].name), 200, `${mode}: refresh after drop`);
  const secondPairBody = { expectedRevision: afterDrop.event.revision,
    idempotencyKey: `rehearsal-${mode}-pair-2` };
  const rematchConflict = await request(`${path}/rounds`, 'admin', 'POST', secondPairBody);
  assert.equal(rematchConflict.response.status, 409, `${mode}: remaining two should trigger a rematch conflict`);
  assert.equal(rematchConflict.response.headers.get('X-Atlas-Pairing-Conflict'), 'true',
    `${mode}: rematch conflict should be explicit`);
  const proposal = rematchConflict.payload.proposedRound;
  assert.equal(proposal.number, 2);
  assert.equal(proposal.tables.length, 1);
  assert.equal(proposal.tables[0].rematch, true);
  assert.deepEqual(new Set([proposal.tables[0].player1, proposal.tables[0].player2]),
    new Set([liveMatch.player1.name, liveMatch.player2.name]));
  const secondPair = expectStatus(await request(`${path}/rounds`, 'admin', 'POST', {
    ...secondPairBody, acceptConflict: true,
  }), 200, `${mode}: explicitly accept unavoidable rematch`);
  assert.equal(secondPair.pairingConflict, true);
  assert.equal(secondPair.rounds.length, 2);
  const roundTwo = secondPair.rounds[1];
  assert.equal(roundTwo.matches.length, 1);
  const secondMatch = roundTwo.matches[0];
  const secondMatchPath = `${path}/matches/2/${secondMatch.number}/report`;
  const roundTwoFirst = expectStatus(await request(secondMatchPath, secondMatch.player1.id, 'POST', {
    expectedRevision: secondPair.revision, matchRevision: secondMatch.revision,
    idempotencyKey: `rehearsal-${mode}-round-2-report-1`, result: 'win',
  }), 200, `${mode}: round two first report`);
  const secondRoundCurrentMatch = roundTwoFirst.rounds[1].matches[0];
  const secondReport = expectStatus(await request(secondMatchPath, secondMatch.player2.id, 'POST', {
    expectedRevision: roundTwoFirst.revision, matchRevision: secondRoundCurrentMatch.revision,
    idempotencyKey: `rehearsal-${mode}-round-2-report-2`, result: 'loss',
  }), 200, `${mode}: round two opponent report`);
  assert.equal(secondReport.rounds[1].status, 'complete');

  const finished = expectStatus(await request(`${path}/finish`, 'admin', 'POST', {
    expectedRevision: secondReport.revision, idempotencyKey: `rehearsal-${mode}-finish`,
  }), 200, `${mode}: finish event`);
  assert.equal(finished.status, 'completed');
  for (const { token } of receipts) {
    const visible = expectStatus(await request(`/api/verify/${token}`, players[0].name), 200, `${mode}: receipt after finish`);
    assert.equal(visible.submission.revealed, true, `${mode}: receipt did not reveal after completion`);
    assert.ok(visible.submission.deck);
  }
  const exportJson = expectStatus(await request(`${path}/export.json`, players[0].name), 200, `${mode}: results export`);
  assert.equal(exportJson.event.completed, true);
  assert.equal(exportJson.standings.length, 3);
  return { mode, eventId, entrants: 3, rounds: secondPair.rounds.length, byeCount: 1,
    disputedThenResolved: true, duplicateReportReplayed: true, forcedRematchAccepted: true, receipts: receipts.length };
}

async function main() {
  assert.ok(readFileSync(wrangler, 'utf8').length, 'Wrangler CLI must be installed');
  let catalog;
  try { catalog = JSON.parse(readFileSync(fixtureCatalogPath, 'utf8')); }
  catch { throw new Error(`Bundled fallback catalog is missing at ${fixtureCatalogPath}; run the local catalog bundling step first.`); }
  assert.equal(catalog.sha, fallbackSha, 'rehearsal must use the checked-in bundled catalog SHA');

  const migrationOutput = cli(['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', persistence, '--force'], 'apply local migrations');
  assert.match(migrationOutput, /0008_card_paths\.sql/i, 'isolated schema must include migration 0008');
  const seedSql = [
    ...identities.map(user => `INSERT INTO users(id,discord_id,display_name,role) VALUES (${sqlValue(user.id)},${sqlValue(user.discord)},${sqlValue(user.name)},${sqlValue(user.role)});`),
    ...identities.map(user => `INSERT INTO sessions(token_hash,user_id,expires_at) VALUES (${sqlValue(user.hash)},${sqlValue(user.id)},unixepoch()+3600);`),
    `INSERT INTO catalog_versions(sha,catalog) VALUES (${sqlValue(fallbackSha)},${sqlValue(JSON.stringify({ ...catalog, artVerified: true }))});`,
    `INSERT INTO catalog_head(singleton,sha,checked_at) VALUES (1,${sqlValue(fallbackSha)},unixepoch());`,
  ].join('\n');
  const seedPath = join(fixtureDir, 'seed.sql');
  writeFileSync(seedPath, seedSql, 'utf8');
  cli(['d1', 'execute', 'DB', '--local', '--persist-to', persistence, '--file', seedPath, '--yes'], 'seed isolated local D1');

  startWorker();
  await waitForWorker();
  const results = [];
  for (const mode of ['normal', 'pack', 'anarchy']) results.push(await checkMode(mode, catalog));
  const statusMeasurement = await measureStatusReads(results[0].eventId);
  console.log('Event rehearsal passed against Wrangler Worker + isolated local D1:');
  for (const result of results) {
    console.log(`- ${result.mode}: ${result.entrants} entrants, ${result.rounds} rounds, ${result.byeCount} bye; `
      + `dispute resolved/audited, duplicate report replayed, forced rematch accepted, ${result.receipts} receipts`);
  }
  console.log(`- Local origin: ${origin}`);
  console.log(`- Catalog SHA: ${fallbackSha}`);
  console.log(statusMeasurement);
}

async function stopAndCleanup() {
  await stopWorker();
  rmSync(persistence, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

try {
  await main();
} catch (error) {
  console.error(error.stack || error);
  if (serverLog.length) console.error(serverLog.join(''));
  process.exitCode = 1;
} finally {
  await stopAndCleanup();
}
