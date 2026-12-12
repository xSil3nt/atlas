import { bodyJson, digest, randomToken, requireUser, session } from './auth.js';
import { syncCatalog } from './catalog.js';
import { eventDeckEntrantData } from './event-decks.js';
import { HttpError, json } from './http.js';

const modes = new Set(['normal', 'pack', 'anarchy']);
const policies = new Set(['none', 'after_event', 'public']);

function safeSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'Enter event settings.');
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const access = input.access ?? 'public';
  const capacity = input.capacity ?? 32;
  const roundCount = input.roundCount ?? input.round_count ?? 3;
  const roundMinutes = input.roundMinutes ?? input.round_minutes ?? 50;
  const buildMinutes = input.buildMinutes ?? input.build_minutes ?? 120;
  const scoring = input.scoring ?? { win: 3, draw: 1, loss: 0 };
  const allowDraws = input.allowDraws ?? input.allow_draws ?? input.drawsAllowed ?? true;
  const packCount = input.packCount ?? input.pack_count ?? 6;
  const resultPolicy = input.resultPolicy ?? input.result_policy ?? 'confirm';
  const deckRevealPolicy = input.deckRevealPolicy ?? input.deck_reveal_policy ?? 'after_event';
  if (!title || title.length > 80 || !['public', 'invite'].includes(access)
      || !Number.isInteger(capacity) || capacity < 2 || capacity > 32
      || !Number.isInteger(roundCount) || roundCount < 1 || roundCount > 12
      || !Number.isInteger(roundMinutes) || roundMinutes < 5 || roundMinutes > 180
      || !Number.isInteger(buildMinutes) || buildMinutes < 30 || buildMinutes > 1440
      || !Number.isInteger(packCount) || packCount < 1 || packCount > 6
      || !scoring || typeof scoring !== 'object' || Array.isArray(scoring)
      || ![scoring.win, scoring.draw, scoring.loss].every(value => Number.isInteger(value) && value >= 0 && value <= 100)
      || scoring.win <= scoring.loss || scoring.win < scoring.draw || scoring.draw < scoring.loss
      || typeof allowDraws !== 'boolean'
      || !['confirm', 'host'].includes(resultPolicy) || !policies.has(deckRevealPolicy)) {
    throw new HttpError(400, 'Check the event title and settings.');
  }
  const settings = {
    title, access, capacity, round_count: roundCount, round_minutes: roundMinutes, build_minutes: buildMinutes,
    result_policy: resultPolicy, deck_reveal_policy: deckRevealPolicy,
    scoring: { win: scoring.win, draw: scoring.draw, loss: scoring.loss }, allow_draws: allowDraws,
    pairing: input.pairing && typeof input.pairing === 'object' && !Array.isArray(input.pairing)
      ? input.pairing : { type: 'swiss' },
  };
  if (input.mode === 'pack') settings.pack_count = packCount;
  if (JSON.stringify(settings).length > 4000) throw new HttpError(400, 'Event settings are too large.');
  return settings;
}

function deadline(value, name) {
  if (!Number.isSafeInteger(value) || value <= Math.floor(Date.now() / 1000) || value > 4102444800) {
    throw new HttpError(400, `Choose a future ${name} deadline.`);
  }
  return value;
}

function randomSeed() {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

async function validatedCatalogHead(env) {
  try {
    const current = await syncCatalog(env);
    if (!current?.sha) throw new Error('Catalogue head unavailable');
    return current.sha;
  } catch {
    throw new HttpError(503, 'The current card catalogue is unavailable. Try again later.');
  }
}

const eventSelect = `SELECT e.id, e.admin_id, e.mode, e.settings, e.catalog_sha, e.rules_version, e.join_code_hash,
  e.status, e.revision, e.registration_deadline, e.checkin_deadline, e.build_deadline,
  e.created_at, e.updated_at, u.display_name AS admin_name
  FROM events e JOIN users u ON u.id = e.admin_id`;

function present(row) {
  return {
    id: row.id, adminName: row.admin_name,
    title: JSON.parse(row.settings).title, mode: row.mode, status: row.status,
    revision: row.revision, settings: JSON.parse(row.settings), catalogSha: row.catalog_sha,
    rulesVersion: row.rules_version,
    deadlines: { registration: row.registration_deadline, checkin: row.checkin_deadline, building: row.build_deadline },
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

async function advanceDeadlines(env, id) {
  // Database time owns deadline transitions; repeated reads are harmless.
  await env.DB.prepare(`UPDATE events SET status = 'checkin', revision = revision + 1, updated_at = unixepoch()
    WHERE id = ? AND status = 'registration' AND registration_deadline IS NOT NULL
      AND registration_deadline <= unixepoch()`).bind(id).run();
  await env.DB.prepare(`UPDATE events SET status = 'locked', revision = revision + 1, updated_at = unixepoch()
    WHERE id = ? AND status = 'building' AND build_deadline IS NOT NULL AND build_deadline <= unixepoch()`)
    .bind(id).run();
}

async function getEvent(env, id, { advance = true } = {}) {
  if (advance) await advanceDeadlines(env, id);
  return env.DB.prepare(eventSelect + ' WHERE e.id = ?').bind(id).first();
}

async function eventRead(request, env, url, id, user) {
  const row = await getEvent(env, id);
  if (!row) throw new HttpError(404, 'Event not found.');
  const settings = JSON.parse(row.settings);
  if (settings.access === 'invite' && row.admin_id !== user?.id && user?.role !== 'admin') {
    const member = user && await env.DB.prepare('SELECT 1 FROM entrants WHERE event_id = ? AND user_id = ?')
      .bind(id, user.id).first();
    if (!member) throw new HttpError(404, 'Event not found.');
  }
  if (url.pathname.endsWith('/status')) {
    const counts = await env.DB.prepare(`SELECT COUNT(*) AS entrants,
      SUM(CASE WHEN status = 'checked_in' THEN 1 ELSE 0 END) AS checked_in
      FROM entrants WHERE event_id = ?`).bind(id).first();
    const membership = user && await env.DB.prepare('SELECT status FROM entrants WHERE event_id = ? AND user_id = ?')
      .bind(id, user.id).first();
    const clock = await env.DB.prepare('SELECT unixepoch() AS now').first();
    return json({ event: { id, status: row.status, revision: row.revision,
      deadlines: { registration: row.registration_deadline, checkin: row.checkin_deadline, building: row.build_deadline },
      entrantCount: counts?.entrants ?? 0, checkedInCount: counts?.checked_in ?? 0,
      joined: Boolean(membership), entrantStatus: membership?.status ?? null }, serverTime: clock.now });
  }
  const counts = await env.DB.prepare(`SELECT COUNT(*) AS entrants,
    SUM(CASE WHEN status = 'checked_in' THEN 1 ELSE 0 END) AS checked_in
    FROM entrants WHERE event_id = ?`).bind(id).first();
  const entrants = await env.DB.prepare(`SELECT x.user_id, x.public_name, x.status, x.checked_in_at, x.joined_at
    FROM entrants x WHERE x.event_id = ? AND x.status <> 'withdrawn'
    ORDER BY x.joined_at LIMIT 32`).bind(id).all();
  const clock = await env.DB.prepare('SELECT unixepoch() AS now').first();
  const entrantData = user ? await eventDeckEntrantData(id, user.id, env, row.mode) : null;
  return json({ event: { ...present(row), entrantCount: counts.entrants, checkedInCount: counts.checked_in },
    entrants: entrants.results.map(x => ({ userId: user?.role === 'admin' || user?.id === x.user_id ? x.user_id : null, name: x.public_name, status: x.status,
      checkedInAt: x.checked_in_at, joinedAt: x.joined_at })), ...(entrantData || {}),
    serverTime: clock.now });
}

async function createEvent(request, env) {
  const admin = await requireUser(request, env, { admin: true, write: true });
  const body = await bodyJson(request);
  const mode = body.mode;
  if (!modes.has(mode)) throw new HttpError(400, 'Choose an existing Atlas mode.');
  const settings = safeSettings({ ...body.settings, title: body.title ?? body.settings?.title, mode,
    access: body.access ?? body.settings?.access });
  const deadlines = body.deadlines ?? body;
  const toUnix = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
    ? Math.floor(Date.parse(value) / 1000) : value;
  const registration = deadline(toUnix(deadlines.registrationDeadline ?? deadlines.registration), 'registration');
  const checkin = deadline(toUnix(deadlines.checkinDeadline ?? deadlines.checkin), 'check-in');
  if (checkin <= registration) throw new HttpError(400, 'Check-in must close after registration.');
  const sha = body.catalogSha;
  if (typeof sha !== 'string' || !/^[a-f0-9]{40}$/.test(sha)) throw new HttpError(400, 'Refresh cards before creating an event.');
  const headSha = await validatedCatalogHead(env);
  if (headSha !== sha) throw new HttpError(409, 'Refresh cards before creating an event.');
  const id = randomToken();
  const inviteCode = settings.access === 'invite' ? randomToken().slice(0, 32) : null;
  const joinHash = inviteCode ? await digest(inviteCode) : null;
  const created = await env.DB.prepare(`INSERT INTO events(id, admin_id, mode, settings, catalog_sha, rules_version,
    status, revision, registration_deadline, checkin_deadline, join_code_hash)
    SELECT ?, u.id, ?, ?, ?, 'atlas-modes-v1', 'registration', 1, ?, ?, ? FROM users u
    WHERE u.id = ? AND u.role = 'admin' AND u.status = 'active'
      AND ? > unixepoch() AND ? > ?
      AND EXISTS (SELECT 1 FROM catalog_head WHERE singleton=1 AND sha=?)`)
    .bind(id, mode, JSON.stringify(settings), sha, registration, checkin, joinHash,
      admin.id, registration, checkin, registration, sha).run();
  if (created.meta.changes !== 1) throw new HttpError(409, 'Refresh cards and choose future event deadlines.');
  const event = await getEvent(env, id, { advance: false });
  return json({ event: present(event), inviteCode }, 201);
}

async function listEvents(request, env) {
  await env.DB.prepare(`UPDATE events SET status = 'checkin', revision = revision + 1, updated_at = unixepoch()
    WHERE status = 'registration' AND registration_deadline IS NOT NULL AND registration_deadline <= unixepoch()`).run();
  await env.DB.prepare(`UPDATE events SET status = 'locked', revision = revision + 1, updated_at = unixepoch()
    WHERE status = 'building' AND build_deadline IS NOT NULL AND build_deadline <= unixepoch()`).run();
  const user = await session(request, env);
  const rows = await env.DB.prepare(`${eventSelect}
    WHERE json_extract(e.settings, '$.access') = 'public' OR e.admin_id = ?
      OR EXISTS (SELECT 1 FROM entrants x WHERE x.event_id = e.id AND x.user_id = ?) OR ? = 'admin'
    ORDER BY CASE WHEN e.status IN ('registration','checkin') THEN 0 WHEN e.status IN ('building','locked','rounds') THEN 1 ELSE 2 END,
      e.registration_deadline DESC LIMIT 50`).bind(user?.id ?? '', user?.id ?? '', user?.role ?? '').all();
  return json({ events: rows.results.map(present) });
}

async function join(request, env, id) {
  const user = await requireUser(request, env, { write: true });
  const body = await bodyJson(request);
  const event = await getEvent(env, id);
  if (!event) throw new HttpError(404, 'Event not found.');
  const settings = JSON.parse(event.settings);
  if (settings.access === 'invite') {
    if (typeof body.inviteCode !== 'string' || await digest(body.inviteCode) !== event.join_code_hash) {
      throw new HttpError(404, 'Event not found.');
    }
  }
  const applied = await env.DB.batch([env.DB.prepare(`INSERT INTO entrants(event_id,user_id,status,public_name)
    SELECT e.id, ?, 'registered', u.display_name FROM events e JOIN users u ON u.id = ? WHERE e.id = ? AND e.status = 'registration'
      AND e.registration_deadline > unixepoch()
      AND (SELECT COUNT(*) FROM entrants x WHERE x.event_id = e.id AND x.status <> 'withdrawn')
        < json_extract(e.settings, '$.capacity')
    ON CONFLICT(event_id,user_id) DO NOTHING RETURNING event_id`).bind(user.id, user.id, id),
    env.DB.prepare(`UPDATE events SET revision=revision+1,updated_at=unixepoch()
      WHERE id=? AND status='registration' AND changes()=1`).bind(id)]);
  const result = applied[0].results?.[0] ?? null;
  if (!result) {
    const existing = await env.DB.prepare('SELECT status FROM entrants WHERE event_id = ? AND user_id = ?').bind(id, user.id).first();
    if (!existing) throw new HttpError(409, 'Registration is closed or the event is full.');
    if (existing.status === 'withdrawn') {
      const reapplied = await env.DB.batch([env.DB.prepare(`UPDATE entrants SET status='registered', checked_in_at=NULL
        WHERE event_id=? AND user_id=? AND status='withdrawn'
          AND EXISTS(SELECT 1 FROM events WHERE id=? AND status='registration' AND registration_deadline>unixepoch())
          AND (SELECT COUNT(*) FROM entrants WHERE event_id=? AND status<>'withdrawn')
            < (SELECT json_extract(settings,'$.capacity') FROM events WHERE id=?) RETURNING status`)
        .bind(id, user.id, id, id, id), env.DB.prepare(`UPDATE events SET revision=revision+1,updated_at=unixepoch()
          WHERE id=? AND status='registration' AND changes()=1`).bind(id)]);
      const rejoined = reapplied[0].results?.[0];
      if (!rejoined) throw new HttpError(409, 'Registration is closed or the event is full.');
      return json({ joined: true, status: 'registered' });
    }
    return json({ joined: true, status: existing.status });
  }
  return json({ joined: true, status: 'registered' }, 201);
}

async function checkIn(request, env, id) {
  const user = await requireUser(request, env, { write: true });
  const event = await getEvent(env, id);
  if (!event) throw new HttpError(404, 'Event not found.');
  const applied = await env.DB.batch([env.DB.prepare(`UPDATE entrants SET status = 'checked_in', checked_in_at = unixepoch()
    WHERE event_id = ? AND user_id = ? AND status = 'registered'
      AND EXISTS (SELECT 1 FROM events e WHERE e.id = ? AND e.status = 'checkin' AND e.checkin_deadline > unixepoch())
    RETURNING checked_in_at`).bind(id, user.id, id),
    env.DB.prepare(`UPDATE events SET revision=revision+1,updated_at=unixepoch()
      WHERE id=? AND status='checkin' AND changes()=1`).bind(id)]);
  const result = applied[0].results?.[0] ?? null;
  if (!result) {
    const event = await getEvent(env, id);
    const entrant = await env.DB.prepare('SELECT status,checked_in_at FROM entrants WHERE event_id=? AND user_id=?').bind(id,user.id).first();
    if (entrant?.status === 'checked_in') return json({ checkedIn: true, checkedInAt: entrant.checked_in_at });
    if (!event) throw new HttpError(404, 'Event not found.');
    throw new HttpError(409, 'Check-in is closed or you are not registered.');
  }
  return json({ checkedIn: true, checkedInAt: result.checked_in_at });
}

async function changeEntrant(request, env, id, kind) {
  const actor = await requireUser(request, env, { write: true, admin: kind === 'disqualify' });
  const body = request.headers.get('Content-Type')?.split(';')[0] === 'application/json' ? await bodyJson(request) : {};
  const userId = kind === 'withdraw' ? actor.id : body.userId;
  const event = await getEvent(env, id);
  if (!event) throw new HttpError(404, 'Event not found.');
  const expectedRevision = body.expectedRevision ?? null;
  if (expectedRevision !== null && !Number.isSafeInteger(expectedRevision)) throw new HttpError(400, 'Refresh the event and try again.');
  const targetStatus = kind === 'withdraw' ? 'withdrawn' : 'disqualified';
  const reason = kind === 'withdraw' ? 'Player withdrew' : body.reason?.trim();
  if (typeof userId !== 'string' || !/^[a-f0-9]{64}$/.test(userId)
      || (kind === 'disqualify' && (!reason || reason.length > 300))) {
    throw new HttpError(400, 'Choose an entrant and enter a reason.');
  }
  const existing = await env.DB.prepare('SELECT status FROM entrants WHERE event_id=? AND user_id=?').bind(id, userId).first();
  if (!existing) throw new HttpError(404, 'Entrant not found.');
  if (existing.status === targetStatus) return json({ status: targetStatus });
  const allowedStates = "'registration','checkin','building','locked','rounds'";
  const applied = await env.DB.batch([env.DB.prepare(`UPDATE entrants SET status=?,checked_in_at=NULL
    WHERE event_id=? AND user_id=? AND status IN ('registered','checked_in')
      AND EXISTS(SELECT 1 FROM events WHERE id=? AND (? IS NULL OR revision=?) AND status IN (${allowedStates}))
      AND EXISTS(SELECT 1 FROM users WHERE id=? AND status='active' AND (?=0 OR role='admin'))
    RETURNING status`).bind(targetStatus, id, userId, id, expectedRevision, expectedRevision, actor.id, kind === 'disqualify' ? 1 : 0),
    env.DB.prepare(`UPDATE events SET revision=revision+1,updated_at=unixepoch()
      WHERE id=? AND (? IS NULL OR revision=?) AND status IN (${allowedStates}) AND changes()=1`)
      .bind(id, expectedRevision, expectedRevision),
    env.DB.prepare(`INSERT INTO audit(id,actor,action,subject,details)
      SELECT ?,?,?,?,json_object('entrant',?,'reason',?) WHERE changes()=1`)
      .bind(randomToken(), actor.id, `entrant ${targetStatus}`, id, userId, reason)]);
  if (!applied[0].results?.length) throw new HttpError(409, 'That entrant can no longer be changed.');
  return json({ status: targetStatus });
}

async function mutate(request, env, id, action) {
  const admin = await requireUser(request, env, { admin: true, write: true });
  const body = request.headers.get('Content-Type')?.split(';')[0] === 'application/json' ? await bodyJson(request) : {};
  const event = await getEvent(env, id, { advance: action !== 'extend' });
  if (!event) throw new HttpError(404, 'Event not found.');
  const expectedRevision = body.expectedRevision ?? event.revision;
  if (action === 'extend') {
    const columns = { registration: 'registration_deadline', checkin: 'checkin_deadline', building: 'build_deadline' };
    const column = columns[body.deadline];
    const until = deadline(body.until, 'extension');
    if (!column || typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 300) {
      throw new HttpError(400, 'Choose a deadline and explain the extension.');
    }
    const allowed = { registration: ['registration'], checkin: ['checkin'], building: ['building'] }[body.deadline];
    const applied = await env.DB.batch([env.DB.prepare(`UPDATE events SET ${column} = ?, revision = revision + 1, updated_at = unixepoch()
      WHERE id = ? AND status IN (${allowed.map(() => '?').join(',')}) AND revision = ?
        AND ? > COALESCE(${column}, 0) AND ? > unixepoch()
        AND EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND status='active')
        RETURNING revision`).bind(until, id, ...allowed, expectedRevision, until, until, admin.id),
      env.DB.prepare(`INSERT INTO audit(id,actor,action,subject,details)
        SELECT ?,?,'event deadline extended',?,json_object('deadline',?,'until',?,'reason',?) WHERE changes()=1`)
        .bind(randomToken(), admin.id, id, body.deadline, until, body.reason.trim())]);
    if (!applied[0].results?.length && !applied[0].meta?.changes) throw new HttpError(409, 'That deadline can no longer be extended.');
  } else {
    const targets = { start: ['checkin', 'building'], lock: ['building', 'locked'], cancel: [null, 'cancelled'] };
    if (!targets[action]) throw new HttpError(404, 'Not found.');
    if (action === 'cancel' && (typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 300)) {
      throw new HttpError(400, 'Explain why the event is cancelled.');
    }
    if (action === 'start') {
      const currentHeadSha = await validatedCatalogHead(env);
      if (currentHeadSha !== event.catalog_sha) throw new HttpError(409, 'The event catalogue is no longer current. Refresh and create a new event.');
      const seeds = (await env.DB.prepare(`SELECT user_id FROM entrants WHERE event_id = ? AND status = 'checked_in' AND seed IS NULL`).bind(id).all())
        .results.map(row => [randomSeed(), row.user_id]);
      const statements = [env.DB.prepare(`UPDATE events SET status = 'building', revision = revision + 1,
        build_deadline = COALESCE(build_deadline, unixepoch() + COALESCE(json_extract(settings, '$.build_minutes'), 120) * 60),
        updated_at = unixepoch()
        WHERE id = ? AND status = 'checkin' AND revision = ?
          AND catalog_sha = (SELECT sha FROM catalog_head WHERE singleton = 1)
          AND EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND status='active') RETURNING revision`).bind(id, expectedRevision, admin.id),
        ...seeds.map(([seed, userId]) => env.DB.prepare(`UPDATE entrants SET seed = ? WHERE event_id = ? AND user_id = ?
          AND status='checked_in' AND seed IS NULL AND EXISTS (SELECT 1 FROM events WHERE id=? AND status='building'
            AND catalog_sha=(SELECT sha FROM catalog_head WHERE singleton=1))`)
          .bind(seed, id, userId, id))];
      const results = await env.DB.batch(statements);
      if (!results[0].results?.length && !results[0].meta?.changes) throw new HttpError(409, 'The event is not ready to start.');
    } else {
      const [from, to] = targets[action];
      const query = action === 'cancel'
        ? `UPDATE events SET status=?,revision=revision+1,updated_at=unixepoch() WHERE id=? AND status NOT IN ('completed','cancelled') AND revision=?
          AND EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND status='active') RETURNING revision`
        : `UPDATE events SET status=?,revision=revision+1,updated_at=unixepoch() WHERE id=? AND status=? AND revision=?
          AND EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND status='active') RETURNING revision`;
      const args = action === 'cancel' ? [to, id, expectedRevision, admin.id] : [to, id, from, expectedRevision, admin.id];
      const statements = [env.DB.prepare(query).bind(...args)];
      if (action === 'cancel') statements.push(env.DB.prepare(`INSERT INTO audit(id,actor,action,subject,details)
        SELECT ?,?,'event cancelled',?,json_object('reason',?) WHERE changes()=1`)
        .bind(randomToken(), admin.id, id, body.reason.trim()));
      const applied = await env.DB.batch(statements);
      if (!applied[0].results?.length && !applied[0].meta?.changes) throw new HttpError(409, 'The event can no longer be changed.');
    }
  }
  const latest = await getEvent(env, id);
  return json({ event: present(latest) });
}

export async function eventsRoute(request, env, url) {
  const path = url.pathname;
  if (path === '/api/events' && request.method === 'POST') return createEvent(request, env);
  if (path === '/api/events' && request.method === 'GET') return listEvents(request, env);
  if (path === '/api/events') throw new HttpError(405, 'Use GET or POST.');
  const match = /^\/api\/events\/([a-f0-9]{64})(?:\/(status|join|check-in|withdraw|disqualify|start|lock|extend|cancel))?$/.exec(path);
  if (!match) return undefined;
  const [, id, action] = match;
  if (!action && request.method === 'GET') return eventRead(request, env, url, id, await session(request, env));
  if (action === 'status' && request.method === 'GET') return eventRead(request, env, url, id, await session(request, env));
  if (action === 'join' && request.method === 'POST') return join(request, env, id);
  if (action === 'check-in' && request.method === 'POST') return checkIn(request, env, id);
  if (action === 'withdraw' && request.method === 'POST') return changeEntrant(request, env, id, action);
  if (action === 'disqualify' && request.method === 'POST') return changeEntrant(request, env, id, action);
  if (['start', 'lock', 'extend', 'cancel'].includes(action) && request.method === 'POST') return mutate(request, env, id, action);
  throw new HttpError(405, 'Method not allowed.');
}
