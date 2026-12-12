import { pairRound, standings } from '../shared/swiss.js';
import { bodyJson, digest, randomToken, requireUser, session } from './auth.js';
import { HttpError, json } from './http.js';

const eventPath = /^\/api\/events\/([a-f0-9]{64})\/(rounds|standings|finish|export\.(?:json|csv))$/;
const matchPath = /^\/api\/events\/([a-f0-9]{64})\/matches\/(\d+)\/(\d+)\/(report|confirm|resolve)$/;
const extendPath = /^\/api\/events\/([a-f0-9]{64})\/rounds\/(\d+)\/extend$/;
const keyPattern = /^[A-Za-z0-9._:-]{8,160}$/;

function validRevision(value) {
  return Number.isSafeInteger(value) && value > 0;
}

export function resultFromReports(first, second) {
  if (!first || !second) return null;
  if (first === 'draw' && second === 'draw') return 'draw';
  if (first === 'win' && second === 'loss') return 'winner1';
  if (first === 'loss' && second === 'win') return 'winner2';
  return 'disputed';
}

async function eventFor(env, id) {
  const row = await env.DB.prepare(`SELECT id, admin_id, mode, settings, status, revision, updated_at
    FROM events WHERE id = ?`).bind(id).first();
  if (!row) throw new HttpError(404, 'Event not found.');
  return { ...row, settings: JSON.parse(row.settings) };
}

async function existingOperation(env, actor, action, key, hash) {
  const row = await env.DB.prepare(`SELECT payload_hash, result FROM operations
    WHERE actor = ? AND action = ? AND request_key = ?`).bind(actor, action, key).first();
  if (!row) return null;
  if (row.payload_hash !== hash) throw new HttpError(409, 'That request key was already used for a different change.');
  if (!row.result) throw new HttpError(409, 'That request is still being processed. Refresh and try again.');
  return JSON.parse(row.result);
}

async function priorOperation(env, actor, action, body, extra = {}) {
  const payloadHash = await digest(JSON.stringify({ ...extra, expectedRevision: body.expectedRevision }));
  return existingOperation(env, actor, action, body.idempotencyKey, payloadHash);
}

function requestFields(body) {
  if (!validRevision(body.expectedRevision) || typeof body.idempotencyKey !== 'string' || !keyPattern.test(body.idempotencyKey)) {
    throw new HttpError(400, 'Refresh the event and try again.');
  }
}

async function beginOperation(env, actor, action, body, extra = {}) {
  requestFields(body);
  const payloadHash = await digest(JSON.stringify({ ...extra, expectedRevision: body.expectedRevision }));
  const prior = await existingOperation(env, actor, action, body.idempotencyKey, payloadHash);
  if (prior) return { prior };
  const id = randomToken();
  try {
    await env.DB.prepare(`INSERT INTO operations(id, actor, action, request_key, payload_hash)
      VALUES (?, ?, ?, ?, ?)`)
      .bind(id, actor, action, body.idempotencyKey, payloadHash).run();
  } catch (error) {
    const repeated = await existingOperation(env, actor, action, body.idempotencyKey, payloadHash);
    if (repeated) return { prior: repeated };
    throw error;
  }
  return { id, payloadHash };
}

async function finishOperation(env, operation, result) {
  await env.DB.prepare('UPDATE operations SET result = ? WHERE id = ?')
    .bind(JSON.stringify(result), operation.id).run();
  return result;
}

async function removeOperation(env, operation) {
  if (operation?.id) await env.DB.prepare('DELETE FROM operations WHERE id = ? AND result IS NULL').bind(operation.id).run();
}

async function readRounds(env, eventId, userId) {
  // Persist timed-out reports as unresolved matches; expiry never selects a winner.
  await env.DB.prepare(`UPDATE matches SET status = 'expired', revision = revision + 1, updated_at = unixepoch()
    WHERE event_id = ? AND status IN ('pending','confirmed') AND deadline IS NOT NULL AND deadline <= unixepoch()`)
    .bind(eventId).run();
  const event = await eventFor(env, eventId);
  const rounds = await env.DB.prepare(`SELECT round_number, status, revision, deadline FROM rounds
    WHERE event_id = ? ORDER BY round_number LIMIT 32`).bind(eventId).all();
  const result = [];
  for (const round of rounds.results) {
    const matches = await env.DB.prepare(`SELECT m.match_number, m.status, m.result, m.revision, m.deadline,
        s1.user_id AS player1_id, e1.public_name AS player1_name,
        s2.user_id AS player2_id, e2.public_name AS player2_name
      FROM matches m
      LEFT JOIN round_seats s1 ON s1.event_id=m.event_id AND s1.round_number=m.round_number AND s1.match_number=m.match_number AND s1.seat=1
      LEFT JOIN entrants e1 ON e1.event_id=s1.event_id AND e1.user_id=s1.user_id
      LEFT JOIN round_seats s2 ON s2.event_id=m.event_id AND s2.round_number=m.round_number AND s2.match_number=m.match_number AND s2.seat=2
      LEFT JOIN entrants e2 ON e2.event_id=s2.event_id AND e2.user_id=s2.user_id
      WHERE m.event_id = ? AND m.round_number = ? ORDER BY m.match_number LIMIT 32`)
      .bind(eventId, round.round_number).all();
    const shaped = [];
    for (const match of matches.results) {
      const reports = await env.DB.prepare(`SELECT user_id, result, revision, updated_at FROM match_reports
        WHERE event_id = ? AND round_number = ? AND match_number = ? ORDER BY user_id`)
        .bind(eventId, round.round_number, match.match_number).all();
      shaped.push({
        number: match.match_number,
        status: match.status,
        result: match.result,
        revision: match.revision,
        deadline: match.deadline,
        player1: match.player1_id ? { id: match.player1_id, name: match.player1_name } : null,
        player2: match.player2_id ? { id: match.player2_id, name: match.player2_name } : null,
        reports: reports.results.map(report => ({ userId: report.user_id, result: report.result,
          revision: report.revision, updatedAt: report.updated_at, mine: report.user_id === userId })),
      });
    }
    result.push({ number: round.round_number, status: round.status, revision: round.revision,
      deadline: round.deadline, matches: shaped });
  }
  return { revision: event.revision, status: event.status, rounds: result };
}

async function readStandings(env, eventId) {
  const event = await eventFor(env, eventId);
  const players = await env.DB.prepare(`SELECT user_id AS id, seed FROM entrants
    WHERE event_id = ? AND status IN ('checked_in','withdrawn','disqualified') ORDER BY seed LIMIT 32`).bind(eventId).all();
  const matches = await env.DB.prepare(`SELECT m.result, s1.user_id AS player1Id, s2.user_id AS player2Id,
      CASE m.result WHEN 'winner1' THEN s1.user_id WHEN 'forfeit1' THEN s1.user_id
        WHEN 'winner2' THEN s2.user_id WHEN 'forfeit2' THEN s2.user_id
        WHEN 'bye' THEN s1.user_id ELSE NULL END AS winnerId
    FROM matches m
    LEFT JOIN round_seats s1 ON s1.event_id=m.event_id AND s1.round_number=m.round_number AND s1.match_number=m.match_number AND s1.seat=1
    LEFT JOIN round_seats s2 ON s2.event_id=m.event_id AND s2.round_number=m.round_number AND s2.match_number=m.match_number AND s2.seat=2
    WHERE m.event_id = ? AND m.status IN ('final','bye') AND m.result IS NOT NULL ORDER BY m.round_number,m.match_number`)
    .bind(eventId).all();
  const scoring = event.settings.scoring || { win: 3, draw: 1, loss: 0 };
  const rows = standings(players.results, matches.results.map(match => ({
    player1Id: match.player1Id, player2Id: match.player2Id, winnerId: match.winnerId,
    result: match.result === 'draw' ? 'draw' : match.result === 'bye' ? 'bye' : null,
  })), { scoring }).map((row, index) => ({ ...row, placement: index + 1 }));
  const names = await env.DB.prepare(`SELECT user_id AS id, public_name AS name FROM entrants WHERE event_id = ?`)
    .bind(eventId).all();
  const nameById = new Map(names.results.map(row => [row.id, row.name]));
  return { revision: event.revision, status: event.status,
    standings: rows.map(row => ({ ...row, name: nameById.get(row.id) || 'Deleted player' })) };
}

async function exportResults(request, env, eventId, format) {
  const event = await eventFor(env, eventId);
  const user = await session(request, env);
  const entrant = user ? await env.DB.prepare(`SELECT 1 FROM entrants WHERE event_id=? AND user_id=?`)
    .bind(eventId, user.id).first() : null;
  if (event.settings.access !== 'public' && !entrant && event.admin_id !== user?.id) {
    throw new HttpError(403, 'Join this event to export results.');
  }
  if (event.status !== 'completed') throw new HttpError(409, 'Results can be exported after the event is finished.');
  const table = await readStandings(env, eventId);
  const rounds = await readRounds(env, eventId, user?.id);
  const publicStandings = table.standings.map(({ name, placement, matchPoints, omw, matchesPlayed, byes }) =>
    ({ name, placement, matchPoints, omw, matchesPlayed, byes }));
  const publicMatches = rounds.rounds.flatMap(round => round.matches.map(match => ({
    round: round.number, table: match.number, player1: match.player1?.name || '', player2: match.player2?.name || '',
    result: match.result, status: match.status,
  })));
  const data = { event: { title: event.settings.title, mode: event.mode, completed: true,
      completedAt: event.updated_at },
    standings: publicStandings, matches: publicMatches };
  if (format === 'json') return json(data, 200, { 'Content-Disposition': 'attachment; filename="atlas-results.json"' });
  const cell = value => {
    const text = String(value ?? '');
    const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const lines = [['Round','Table','Player 1','Player 2','Result','Status'], ...publicMatches.map(row =>
    [row.round, row.table, row.player1, row.player2, row.result, row.status])];
  return new Response(lines.map(row => row.map(cell).join(',')).join('\r\n'), {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="atlas-results.csv"',
      'Cache-Control': 'no-store' },
  });
}

async function createRound(request, env, eventId) {
  const admin = await requireUser(request, env, { admin: true, write: true });
  const body = await bodyJson(request);
  requestFields(body);
  const action = `event:${eventId}:pair`;
  const prior = await priorOperation(env, admin.id, action, body, { acceptConflict: body.acceptConflict === true });
  if (prior) return json(prior);
  const event = await eventFor(env, eventId);
  if (event.revision !== body.expectedRevision) throw new HttpError(409, 'The event changed. Refresh and retry.');
  if (!['locked', 'rounds'].includes(event.status)) throw new HttpError(409, 'The event is not ready for pairings.');
  const previous = await env.DB.prepare(`SELECT round_number, status FROM rounds WHERE event_id = ? ORDER BY round_number DESC LIMIT 1`)
    .bind(eventId).first();
  const roundNumber = (previous?.round_number || 0) + 1;
  if (previous && previous.status !== 'complete') throw new HttpError(409, 'Resolve every match before pairing the next round.');
  const totalRounds = Number(event.settings.round_count || 0);
  if (!Number.isSafeInteger(totalRounds) || totalRounds < 1 || roundNumber > totalRounds) {
    throw new HttpError(409, 'All configured rounds have already been paired.');
  }
  const players = await env.DB.prepare(`SELECT user_id AS id, seed, public_name AS name FROM entrants
    WHERE event_id = ? AND status = 'checked_in' ORDER BY seed LIMIT 32`).bind(eventId).all();
  if (players.results.length < 2) throw new HttpError(409, 'At least two checked-in players are required.');
  const past = await env.DB.prepare(`SELECT m.result, s1.user_id AS player1Id, s2.user_id AS player2Id,
      CASE m.result WHEN 'winner1' THEN s1.user_id WHEN 'forfeit1' THEN s1.user_id
        WHEN 'winner2' THEN s2.user_id WHEN 'forfeit2' THEN s2.user_id
        WHEN 'bye' THEN s1.user_id ELSE NULL END AS winnerId
    FROM matches m LEFT JOIN round_seats s1 ON s1.event_id=m.event_id AND s1.round_number=m.round_number AND s1.match_number=m.match_number AND s1.seat=1
    LEFT JOIN round_seats s2 ON s2.event_id=m.event_id AND s2.round_number=m.round_number AND s2.match_number=m.match_number AND s2.seat=2
    WHERE m.event_id = ? AND m.status IN ('final','bye') AND m.result IS NOT NULL ORDER BY m.round_number,m.match_number`)
    .bind(eventId).all();
  const pairings = pairRound(players.results, past.results.map(row => ({ player1Id: row.player1Id,
    player2Id: row.player2Id, winnerId: row.winnerId,
    result: row.result === 'draw' ? 'draw' : row.result === 'bye' ? 'bye' : null,
  })), { round: roundNumber, seed: eventId + ':' + roundNumber,
    scoring: event.settings.scoring || { win: 3, draw: 1, loss: 0 } });
  if (pairings.conflict && body.acceptConflict !== true) {
    const names = new Map(players.results.map(player => [player.id, player.name]));
    const tables = pairings.pairs.map(({ player1Id, player2Id }) => ({
      player1: names.get(player1Id),
      player2: names.get(player2Id) ?? null,
      rematch: pairings.rematches.some(pair => pair.player1Id === player1Id && pair.player2Id === player2Id),
    }));
    return json({ error: 'A rematch-free pairing is unavailable.', proposedRound: { number: roundNumber, tables } },
      409, { 'X-Atlas-Pairing-Conflict': 'true' });
  }
  const operation = await beginOperation(env, admin.id, action, body,
    { acceptConflict: body.acceptConflict === true });
  if (operation.prior) return json(operation.prior);
  const nowDuration = Number(event.settings.round_minutes || 0) * 60;
  const statements = [
    env.DB.prepare(`INSERT INTO rounds(event_id,round_number,status,deadline)
      SELECT ?,?,'open',CASE WHEN ?>0 THEN unixepoch()+? ELSE NULL END
      WHERE EXISTS(SELECT 1 FROM events WHERE id=? AND revision=? AND status IN ('locked','rounds'))`)
      .bind(eventId, roundNumber, nowDuration, nowDuration, eventId, body.expectedRevision),
  ];
  for (const [index, pair] of pairings.pairs.entries()) {
    const matchNumber = index + 1;
    const isBye = pair.player2Id == null;
    statements.push(env.DB.prepare(`INSERT INTO matches(event_id,round_number,match_number,status,result,deadline)
      SELECT ?,?,?,?, ?,CASE WHEN ?>0 THEN unixepoch()+? ELSE NULL END
      WHERE EXISTS(SELECT 1 FROM rounds WHERE event_id=? AND round_number=? AND EXISTS
        (SELECT 1 FROM events WHERE id=? AND revision=? AND status IN ('locked','rounds')))`)
      .bind(eventId, roundNumber, matchNumber, isBye ? 'bye' : 'pending', isBye ? 'bye' : null,
        nowDuration, nowDuration, eventId, roundNumber, eventId, body.expectedRevision));
    statements.push(env.DB.prepare(`INSERT INTO round_seats(event_id,round_number,match_number,user_id,seat)
      SELECT ?,?,?,?,1 WHERE EXISTS(SELECT 1 FROM matches WHERE event_id=? AND round_number=? AND match_number=?
        AND EXISTS(SELECT 1 FROM events WHERE id=? AND revision=?))`)
      .bind(eventId, roundNumber, matchNumber, pair.player1Id, eventId, roundNumber, matchNumber, eventId, body.expectedRevision));
    if (!isBye) statements.push(env.DB.prepare(`INSERT INTO round_seats(event_id,round_number,match_number,user_id,seat)
      SELECT ?,?,?,?,2 WHERE EXISTS(SELECT 1 FROM matches WHERE event_id=? AND round_number=? AND match_number=?
        AND EXISTS(SELECT 1 FROM events WHERE id=? AND revision=?))`)
      .bind(eventId, roundNumber, matchNumber, pair.player2Id, eventId, roundNumber, matchNumber, eventId, body.expectedRevision));
  }
  statements.push(env.DB.prepare(`UPDATE events SET status='rounds',revision=revision+1,updated_at=unixepoch()
    WHERE id=? AND revision=? AND status IN ('locked','rounds') AND EXISTS(SELECT 1 FROM rounds WHERE event_id=? AND round_number=?)`)
    .bind(eventId, body.expectedRevision, eventId, roundNumber));
  try {
    const writes = await env.DB.batch(statements);
    if (writes[0].meta.changes !== 1 || writes.at(-1).meta.changes !== 1) {
      throw new HttpError(409, 'The event changed. Refresh and retry.');
    }
    const result = await readRounds(env, eventId, admin.id);
    result.pairingConflict = pairings.conflict;
    return json(await finishOperation(env, operation, result));
  } catch (error) {
    await removeOperation(env, operation);
    throw error;
  }
}

async function extendRound(request, env, eventId, roundNumber) {
  const admin = await requireUser(request, env, { admin: true, write: true });
  const body = await bodyJson(request);
  requestFields(body);
  if (!validRevision(body.roundRevision) || !Number.isSafeInteger(body.minutes) || body.minutes < 1 || body.minutes > 180
      || typeof body.reason !== 'string' || !body.reason.trim() || body.reason.trim().length > 300) {
    throw new HttpError(400, 'Choose an extension from 1 to 180 minutes and enter a reason.');
  }
  const action = `event:${eventId}:round:${roundNumber}:extend`;
  const operationExtra = { roundRevision: body.roundRevision, minutes: body.minutes, reason: body.reason.trim() };
  const prior = await priorOperation(env, admin.id, action, body, operationExtra);
  if (prior) return json(prior);
  const event = await eventFor(env, eventId);
  if (event.status !== 'rounds' || event.revision !== body.expectedRevision) {
    throw new HttpError(409, 'The event changed. Refresh and try again.');
  }
  const round = await env.DB.prepare(`SELECT status,revision,deadline FROM rounds WHERE event_id=? AND round_number=?`)
    .bind(eventId, roundNumber).first();
  if (!round) throw new HttpError(404, 'Round not found.');
  if (round.status !== 'open' || round.revision !== body.roundRevision) {
    throw new HttpError(409, 'Only the active unresolved round can be extended.');
  }
  const later = await env.DB.prepare('SELECT 1 FROM rounds WHERE event_id=? AND round_number>? LIMIT 1')
    .bind(eventId, roundNumber).first();
  if (later) throw new HttpError(409, 'Only the latest round can be extended.');
  const operation = await beginOperation(env, admin.id, action, body, operationExtra);
  if (operation.prior) return json(operation.prior);
  const auditId = randomToken();
  try {
    const writes = await env.DB.batch([
      env.DB.prepare(`UPDATE rounds SET deadline=unixepoch()+?*60,revision=revision+1
        WHERE event_id=? AND round_number=? AND status='open' AND revision=?
          AND EXISTS(SELECT 1 FROM events WHERE id=? AND revision=? AND status='rounds')
          AND NOT EXISTS(SELECT 1 FROM rounds later WHERE later.event_id=? AND later.round_number>?)`)
        .bind(body.minutes, eventId, roundNumber, body.roundRevision, eventId, body.expectedRevision, eventId, roundNumber),
      env.DB.prepare(`UPDATE matches SET
          status=CASE WHEN status='expired' AND result IS NULL THEN 'pending' ELSE status END,
          deadline=unixepoch()+?*60,revision=revision+1,updated_at=unixepoch()
        WHERE event_id=? AND round_number=?
          AND (status IN ('pending','confirmed') OR (status='expired' AND result IS NULL
            AND (SELECT COUNT(*) FROM match_reports WHERE event_id=matches.event_id
              AND round_number=matches.round_number AND match_number=matches.match_number)<2))
          AND EXISTS(SELECT 1 FROM rounds WHERE event_id=? AND round_number=? AND revision=?+1 AND status='open')
          AND EXISTS(SELECT 1 FROM events WHERE id=? AND revision=? AND status='rounds')`)
        .bind(body.minutes, eventId, roundNumber, eventId, roundNumber, body.roundRevision, eventId, body.expectedRevision),
      env.DB.prepare(`INSERT INTO audit(id,actor,action,subject,details)
        SELECT ?,?,'round deadline extension',?,json_object('round',?,'previousDeadline',?,'deadline',unixepoch()+?*60,'minutes',?,'reason',?)
        WHERE EXISTS(SELECT 1 FROM rounds WHERE event_id=? AND round_number=? AND revision=?+1 AND status='open')
          AND EXISTS(SELECT 1 FROM events WHERE id=? AND revision=? AND status='rounds')`)
        .bind(auditId, admin.id, eventId, roundNumber, round.deadline, body.minutes, body.minutes, body.reason.trim(),
          eventId, roundNumber, body.roundRevision, eventId, body.expectedRevision),
      env.DB.prepare(`UPDATE events SET revision=revision+1,updated_at=unixepoch()
        WHERE id=? AND revision=? AND status='rounds'
          AND EXISTS(SELECT 1 FROM rounds WHERE event_id=? AND round_number=? AND revision=?+1 AND status='open')
          AND EXISTS(SELECT 1 FROM audit WHERE id=?)`)
        .bind(eventId, body.expectedRevision, eventId, roundNumber, body.roundRevision, auditId),
    ]);
    if (writes[0].meta.changes !== 1 || writes[2].meta.changes !== 1 || writes[3].meta.changes !== 1) {
      throw new HttpError(409, 'The round changed. Refresh and retry.');
    }
    const response = await readRounds(env, eventId, admin.id);
    return json(await finishOperation(env, operation, response));
  } catch (error) { await removeOperation(env, operation); throw error; }
}

async function report(request, env, eventId, roundNumber, matchNumber, operationName) {
  const user = await requireUser(request, env, { write: true });
  const body = await bodyJson(request);
  const allowed = operationName === 'report' ? ['win','loss','draw'] : [];
  if (operationName === 'report' && !allowed.includes(body.result)) throw new HttpError(400, 'Choose a valid match result.');
  requestFields(body);
  if (!validRevision(body.matchRevision)) throw new HttpError(400, 'Refresh the match and try again.');
  const action = `event:${eventId}:match:${roundNumber}:${matchNumber}:${operationName}`;
  const operationExtra = { ...(operationName === 'report' ? { result: body.result } : {}), matchRevision: body.matchRevision };
  const prior = await priorOperation(env, user.id, action, body, operationExtra);
  if (prior) return json(prior);
  const event = await eventFor(env, eventId);
  if (event.status !== 'rounds' || event.revision !== body.expectedRevision) throw new HttpError(409, 'The event changed. Refresh and try again.');
  if (operationName === 'report' && body.result === 'draw' && event.settings.allow_draws === false) {
    throw new HttpError(400, 'This event does not allow drawn matches.');
  }
  const match = await env.DB.prepare(`SELECT status,revision,result,deadline FROM matches
    WHERE event_id=? AND round_number=? AND match_number=?`).bind(eventId, roundNumber, matchNumber).first();
  if (!match) throw new HttpError(404, 'Match not found.');
  if (!['pending','confirmed'].includes(match.status) || match.revision !== body.matchRevision) {
    throw new HttpError(409, 'This match changed or is no longer accepting reports.');
  }
  const databaseTime = match.deadline == null ? null : await env.DB.prepare('SELECT unixepoch() AS now').first();
  if (match.deadline != null && match.deadline <= databaseTime.now) {
    await env.DB.prepare(`UPDATE matches SET status='expired',revision=revision+1,updated_at=unixepoch()
      WHERE event_id=? AND round_number=? AND match_number=? AND status IN ('pending','confirmed') AND deadline<=unixepoch()`)
      .bind(eventId, roundNumber, matchNumber).run();
    throw new HttpError(409, 'The report deadline passed. Ask an admin to resolve the match.');
  }
  const seats = await env.DB.prepare(`SELECT seat,user_id FROM round_seats WHERE event_id=? AND round_number=? AND match_number=?`)
    .bind(eventId, roundNumber, matchNumber).all();
  const own = seats.results.find(row => row.user_id === user.id);
  if (!own) throw new HttpError(403, 'Only a player in this match can report.');
  const operation = await beginOperation(env, user.id, action, body, operationExtra);
  if (operation.prior) return json(operation.prior);
  const reports = await env.DB.prepare(`SELECT seat, result FROM match_reports r JOIN round_seats s
      USING(event_id,round_number,user_id) WHERE r.event_id=? AND r.round_number=? AND r.match_number=?`)
    .bind(eventId, roundNumber, matchNumber).all();
  const current = new Map(reports.results.map(row => [row.seat, row.result]));
  let status = match.status;
  let result = match.result;
  if (operationName === 'confirm') {
    const opponentReport = current.get(own.seat === 1 ? 2 : 1);
    if (!opponentReport) { await removeOperation(env, operation); throw new HttpError(409, 'There is no opponent report to confirm.'); }
    if (opponentReport === 'draw' && event.settings.allow_draws === false) {
      await removeOperation(env, operation);
      throw new HttpError(409, 'This event does not allow drawn matches. Ask an admin to resolve the report.');
    }
    body.result = opponentReport === 'draw' ? 'draw' : opponentReport === 'win' ? 'loss' : 'win';
    const ownReport = current.get(own.seat);
    if (ownReport && ownReport !== body.result) {
      await removeOperation(env, operation);
      throw new HttpError(409, 'Your earlier report conflicts with the opponent report. Ask an admin to resolve it.');
    }
    result = opponentReport === 'draw' ? 'draw' : opponentReport === 'win' ? (own.seat === 1 ? 'winner2' : 'winner1') : (own.seat === 1 ? 'winner1' : 'winner2');
    status = 'final';
  } else {
    const ownReport = current.get(own.seat);
    const opponentReport = current.get(own.seat === 1 ? 2 : 1);
    if (ownReport && ownReport !== body.result) { await removeOperation(env, operation); throw new HttpError(409, 'You already reported a different result. Ask an admin to resolve it.'); }
    const first = own.seat === 1 ? body.result : opponentReport;
    const second = own.seat === 2 ? body.result : opponentReport;
    const matchResult = resultFromReports(first, second);
    if (matchResult === 'disputed') status = 'disputed';
    else if (matchResult) {
      result = matchResult;
      status = event.settings.result_policy === 'host' ? 'confirmed' : 'final';
    }
    else status = 'pending';
  }
  try {
  const changed = await env.DB.batch([
    env.DB.prepare(`INSERT INTO match_reports(event_id,round_number,match_number,user_id,result)
      SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM events WHERE id=? AND revision=? AND status='rounds')
        AND EXISTS(SELECT 1 FROM matches WHERE event_id=? AND round_number=? AND match_number=?
          AND revision=? AND status IN ('pending','confirmed') AND (deadline IS NULL OR deadline>unixepoch()))
      ON CONFLICT(event_id,round_number,match_number,user_id) DO UPDATE SET result=excluded.result,
        revision=match_reports.revision+1,updated_at=unixepoch()
      WHERE match_reports.result=excluded.result`)
      .bind(eventId, roundNumber, matchNumber, user.id, body.result || current.get(own.seat), eventId, body.expectedRevision,
        eventId, roundNumber, matchNumber, body.matchRevision),
    env.DB.prepare(`UPDATE matches SET status=?,result=?,revision=revision+1,updated_at=unixepoch()
      WHERE event_id=? AND round_number=? AND match_number=? AND revision=? AND EXISTS(SELECT 1 FROM events WHERE id=? AND revision=?)`)
      .bind(status, result, eventId, roundNumber, matchNumber, body.matchRevision, eventId, body.expectedRevision),
    env.DB.prepare(`UPDATE events SET revision=revision+1,updated_at=unixepoch()
      WHERE id=? AND revision=? AND status='rounds' AND EXISTS(SELECT 1 FROM matches
        WHERE event_id=? AND round_number=? AND match_number=? AND revision=?+1 AND status=?
          AND COALESCE(result,'')=COALESCE(?,'') )`)
      .bind(eventId, body.expectedRevision, eventId, roundNumber, matchNumber, body.matchRevision, status, result),
  ]);
    if (changed[1].meta.changes !== 1 || changed[2].meta.changes !== 1) throw new HttpError(409, 'The match changed. Refresh and retry.');
    await refreshRound(env, eventId, roundNumber);
    const response = await readRounds(env, eventId, user.id);
    return json(await finishOperation(env, operation, response));
  } catch (error) { await removeOperation(env, operation); throw error; }
}

async function refreshRound(env, eventId, roundNumber) {
  const totals = await env.DB.prepare(`SELECT COUNT(*) AS total,
    SUM(CASE WHEN status IN ('final','bye') THEN 1 ELSE 0 END) AS done FROM matches
    WHERE event_id=? AND round_number=?`).bind(eventId, roundNumber).first();
  if (totals.total && totals.done === totals.total) {
    await env.DB.prepare(`UPDATE rounds SET status='complete',revision=revision+1
      WHERE event_id=? AND round_number=? AND status='open'`).bind(eventId, roundNumber).run();
  }
}

async function resolve(request, env, eventId, roundNumber, matchNumber) {
  const admin = await requireUser(request, env, { admin: true, write: true });
  const body = await bodyJson(request);
  const allowed = ['winner1','winner2','draw','forfeit1','forfeit2'];
  if (!allowed.includes(body.result) || typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 300
      || typeof body.acknowledgeLaterRounds !== 'boolean') throw new HttpError(400, 'Choose a result and enter a reason.');
  requestFields(body);
  if (!validRevision(body.matchRevision)) throw new HttpError(400, 'Refresh the match and try again.');
  const action = `event:${eventId}:match:${roundNumber}:${matchNumber}:resolve`;
  const operationExtra = { result: body.result, reason: body.reason.trim(), matchRevision: body.matchRevision,
    acknowledgeLaterRounds: body.acknowledgeLaterRounds };
  const prior = await priorOperation(env, admin.id, action, body, operationExtra);
  if (prior) return json(prior);
  const event = await eventFor(env, eventId);
  if (event.status !== 'rounds' || event.revision !== body.expectedRevision) throw new HttpError(409, 'The event changed. Refresh and try again.');
  if (body.result === 'draw' && event.settings.allow_draws === false) throw new HttpError(400, 'This event does not allow drawn matches.');
  const match = await env.DB.prepare(`SELECT status,result,revision FROM matches
    WHERE event_id=? AND round_number=? AND match_number=?`).bind(eventId, roundNumber, matchNumber).first();
  if (!match) throw new HttpError(404, 'Match not found.');
  if (match.revision !== body.matchRevision) throw new HttpError(409, 'This match changed. Refresh and retry.');
  const later = await env.DB.prepare('SELECT 1 FROM rounds WHERE event_id=? AND round_number>? LIMIT 1')
    .bind(eventId, roundNumber).first();
  if (later && !body.acknowledgeLaterRounds) throw new HttpError(409, 'A later round already exists. Acknowledge that correction before continuing.');
  const operation = await beginOperation(env, admin.id, action, body, operationExtra);
  if (operation.prior) return json(operation.prior);
  const auditId = randomToken();
  try {
    const writes = await env.DB.batch([
      env.DB.prepare(`INSERT INTO audit(id,actor,action,subject,details)
        SELECT ?,?,'match resolution',?,json_object('round',?,'match',?,'previousResult',?,'result',?,'reason',?,'acknowledgeLaterRounds',?)
      WHERE EXISTS(SELECT 1 FROM events WHERE id=? AND revision=?)
        AND EXISTS(SELECT 1 FROM matches WHERE event_id=? AND round_number=? AND match_number=? AND revision=?)`)
        .bind(auditId, admin.id, eventId, roundNumber, matchNumber, match.result, body.result, body.reason.trim(),
          body.acknowledgeLaterRounds ? 1 : 0, eventId, body.expectedRevision, eventId, roundNumber, matchNumber, body.matchRevision),
      env.DB.prepare(`DELETE FROM match_reports WHERE event_id=? AND round_number=? AND match_number=?
        AND EXISTS(SELECT 1 FROM events WHERE id=? AND revision=?)
        AND EXISTS(SELECT 1 FROM matches WHERE event_id=? AND round_number=? AND match_number=? AND revision=?)`)
        .bind(eventId, roundNumber, matchNumber, eventId, body.expectedRevision, eventId, roundNumber, matchNumber, body.matchRevision),
      env.DB.prepare(`UPDATE matches SET status='final',result=?,revision=revision+1,updated_at=unixepoch()
      WHERE event_id=? AND round_number=? AND match_number=? AND revision=?
          AND EXISTS(SELECT 1 FROM audit WHERE id=? AND EXISTS(SELECT 1 FROM events WHERE id=? AND revision=?))`)
        .bind(body.result, eventId, roundNumber, matchNumber, body.matchRevision, auditId, eventId, body.expectedRevision),
      env.DB.prepare(`UPDATE events SET revision=revision+1,updated_at=unixepoch()
        WHERE id=? AND revision=? AND status='rounds' AND EXISTS(SELECT 1 FROM matches
          WHERE event_id=? AND round_number=? AND match_number=? AND revision=?+1 AND status='final' AND result=?)`)
        .bind(eventId, body.expectedRevision, eventId, roundNumber, matchNumber, body.matchRevision, body.result),
    ]);
    if (writes[2].meta.changes !== 1 || writes[3].meta.changes !== 1) throw new HttpError(409, 'The match changed. Refresh and retry.');
    await refreshRound(env, eventId, roundNumber);
    const response = await readRounds(env, eventId, admin.id);
    return json(await finishOperation(env, operation, response));
  } catch (error) { await removeOperation(env, operation); throw error; }
}

async function finish(request, env, eventId) {
  const admin = await requireUser(request, env, { admin: true, write: true });
  const body = await bodyJson(request);
  requestFields(body);
  const action = `event:${eventId}:finish`;
  const prior = await priorOperation(env, admin.id, action, body);
  if (prior) return json(prior);
  const event = await eventFor(env, eventId);
  if (event.status === 'completed') {
    throw new HttpError(409, 'This event is already finished.');
  }
  if (event.status !== 'rounds' || event.revision !== body.expectedRevision) throw new HttpError(409, 'The event changed. Refresh and retry.');
  const expectedRounds = Number(event.settings.round_count || 0);
  const roundState = await env.DB.prepare(`SELECT COUNT(*) AS total,SUM(CASE WHEN status='complete' THEN 1 ELSE 0 END) AS done
    FROM rounds WHERE event_id=?`).bind(eventId).first();
  if (!expectedRounds || roundState.total !== expectedRounds || roundState.done !== expectedRounds) {
    throw new HttpError(409, 'Complete every configured round before finishing the event.');
  }
  const operation = await beginOperation(env, admin.id, action, body);
  if (operation.prior) return json(operation.prior);
  try {
    const updated = await env.DB.prepare(`UPDATE events SET status='completed',revision=revision+1,updated_at=unixepoch()
      WHERE id=? AND revision=? AND status='rounds'`).bind(eventId, body.expectedRevision).run();
    if (updated.meta.changes !== 1) throw new HttpError(409, 'The event changed. Refresh and retry.');
    const completed = await eventFor(env, eventId);
    const response = { ...(await readStandings(env, eventId)), finishedAt: completed.updated_at };
    return json(await finishOperation(env, operation, response));
  } catch (error) { await removeOperation(env, operation); throw error; }
}

export async function eventRoundsRoute(request, env, url) {
  const path = url.pathname;
  let extension = extendPath.exec(path);
  if (extension) {
    if (request.method !== 'POST') throw new HttpError(405, 'Use POST to extend a round.');
    const roundNumber = Number(extension[2]);
    if (!Number.isSafeInteger(roundNumber) || roundNumber < 1) throw new HttpError(404, 'Round not found.');
    return extendRound(request, env, extension[1], roundNumber);
  }
  let match = eventPath.exec(path);
  if (match) {
    const [, eventId, action] = match;
    if (action === 'export.json' || action === 'export.csv') {
      if (request.method !== 'GET') throw new HttpError(405, 'Use GET to export results.');
      return exportResults(request, env, eventId, action.slice('export.'.length));
    }
    if (action === 'rounds' && request.method === 'GET') {
      const event = await eventFor(env, eventId);
      const user = await session(request, env);
      const entrant = user ? await env.DB.prepare(`SELECT 1 FROM entrants WHERE event_id=? AND user_id=?`).bind(eventId, user.id).first() : null;
      if (event.settings.access !== 'public' && !entrant && event.admin_id !== user?.id) throw new HttpError(403, 'Join this event to view its rounds.');
      return json(await readRounds(env, eventId, user?.id));
    }
    if (action === 'standings' && request.method === 'GET') {
      const event = await eventFor(env, eventId);
      const user = await session(request, env);
      const entrant = user ? await env.DB.prepare(`SELECT 1 FROM entrants WHERE event_id=? AND user_id=?`).bind(eventId, user.id).first() : null;
      if (event.settings.access !== 'public' && !entrant && event.admin_id !== user?.id) throw new HttpError(403, 'Join this event to view standings.');
      return json(await readStandings(env, eventId));
    }
    if (action === 'rounds' && request.method === 'POST') return createRound(request, env, eventId);
    if (action === 'finish' && request.method === 'POST') return finish(request, env, eventId);
    throw new HttpError(405, 'That event action is not supported.');
  }
  match = matchPath.exec(path);
  if (match) {
    if (request.method !== 'POST') throw new HttpError(405, 'Use POST for match actions.');
    const [, eventId, roundText, matchText, action] = match;
    const roundNumber = Number(roundText), matchNumber = Number(matchText);
    if (!Number.isSafeInteger(roundNumber) || roundNumber < 1 || !Number.isSafeInteger(matchNumber) || matchNumber < 1) {
      throw new HttpError(404, 'Match not found.');
    }
    if (action === 'resolve') return resolve(request, env, eventId, roundNumber, matchNumber);
    return report(request, env, eventId, roundNumber, matchNumber, action);
  }
  return undefined;
}
