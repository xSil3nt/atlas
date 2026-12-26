import { makePack } from '../packs/src/pack.js';
import { buildDoubleElimBracket, downstreamMatchIds, recomputeBracket } from '../shared/bracket.js';
import { validateTournamentDeck } from '../shared/deck-rules.js';
import { bodyJson, randomToken, requireUser, session } from './auth.js';
import { eventArtworkUrl, latestCatalogRecord } from './catalog.js';
import { HttpError, json } from './http.js';

const MODES = new Set(['normal', 'pack', 'anarchy']);
const MAX_PLAYERS = 32;

function randomFraction() {
  return crypto.getRandomValues(new Uint32Array(1))[0] / 0x100000000;
}

function inventoryFromPacks(packs, openedCount) {
  const inventory = {};
  const opened = Array.isArray(packs) ? packs.slice(0, openedCount) : [];
  for (const pack of opened) {
    for (const card of pack) {
      if (card?.path) inventory[card.path] = (inventory[card.path] || 0) + 1;
    }
  }
  return inventory;
}

function catalogCards(env, catalog, sha) {
  const decks = Object.values(catalog?.decks || {}).flat().map(card => ({ ...card, resource: false }));
  const resources = (Array.isArray(catalog?.resources) ? catalog.resources : []).map(card => ({
    ...card,
    resource: true,
    corpse: card.resourceType === 'peculiar' || card.type === 'Peculiar Corpse',
  }));
  return [...decks, ...resources].map(card => ({
    ...card,
    key: card.path,
    url: eventArtworkUrl(env, sha, card.path),
    back: eventArtworkUrl(env, sha, card.resource ? 'resback.png' : 'mainback.png'),
  }));
}

async function getLiveCatalog(env) {
  const record = await latestCatalogRecord(env);
  if (!record?.catalog) throw new HttpError(503, 'Card catalog is unavailable. Try again later.');
  try {
    return { sha: record.sha, catalog: JSON.parse(record.catalog) };
  } catch {
    throw new HttpError(503, 'Card catalog is unavailable. Try again later.');
  }
}

function parseSignupClosesAt(value, { requireFuture = false } = {}) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = typeof value === 'string' && Number.isFinite(Date.parse(value))
    ? Math.floor(Date.parse(value) / 1000)
    : value;
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > 4102444800 || (requireFuture && parsed <= now)) {
    throw new HttpError(400, 'Choose a valid future signup close date.');
  }
  return parsed;
}

function isSignupsClosed(row, now = Math.floor(Date.now() / 1000)) {
  return Boolean(row.signups_closed) || (row.signup_closes_at != null && row.signup_closes_at <= now);
}

function presentEvent(row, now = Math.floor(Date.now() / 1000)) {
  return {
    id: row.id,
    title: row.title,
    mode: row.mode,
    packCount: row.pack_count,
    publicDecks: Boolean(row.public_decks),
    status: row.status,
    signupsClosed: isSignupsClosed(row, now),
    manualSignupsClosed: Boolean(row.signups_closed),
    signupClosesAt: row.signup_closes_at,
    hostName: row.host_name ?? 'Admin',
    playerCount: row.player_count ?? undefined,
    createdAt: row.created_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    updatedAt: row.updated_at,
  };
}

async function getEventRow(env, eventId) {
  return env.DB.prepare(`SELECT e.*, u.display_name AS host_name
    FROM events e JOIN users u ON u.id = e.created_by WHERE e.id = ?`).bind(eventId).first();
}

async function getPlayerRows(env, eventId) {
  const result = await env.DB.prepare(`SELECT ep.event_id, ep.user_id, u.display_name, ep.seed, ep.deck,
    ep.deck_submitted_at, ep.packs, ep.packs_opened, ep.joined_at
    FROM event_players ep JOIN users u ON u.id = ep.user_id
    WHERE ep.event_id = ? ORDER BY ep.seed ASC, ep.joined_at ASC`).bind(eventId).all();
  return result.results;
}

async function getMatchRows(env, eventId) {
  const result = await env.DB.prepare(`SELECT event_id, match_id, bracket, round, position,
    player1_id, player2_id, p1_pick, p2_pick, winner_id, status
    FROM event_matches WHERE event_id = ?`).bind(eventId).all();
  return result.results;
}

async function recompactSeeds(env, eventId, orderedUserIds = null) {
  const ids = orderedUserIds ?? (await getPlayerRows(env, eventId)).map(row => row.user_id);
  if (!ids.length) return;
  await env.DB.batch([
    ...ids.map((userId, index) => env.DB.prepare(
      "UPDATE event_players SET seed = ? WHERE event_id = ? AND user_id = ? AND EXISTS (SELECT 1 FROM events WHERE id = ? AND status = 'open')",
    ).bind(index + 1, eventId, userId, eventId)),
    env.DB.prepare("UPDATE events SET updated_at = unixepoch() WHERE id = ? AND status = 'open'").bind(eventId),
  ]);
}

function matchMapFromRows(rows) {
  return new Map(rows.map(row => [row.match_id, {
    matchId: row.match_id,
    bracket: row.bracket,
    round: row.round,
    position: row.position,
    player1Id: row.player1_id,
    player2Id: row.player2_id,
    p1Pick: row.p1_pick,
    p2Pick: row.p2_pick,
    winnerId: row.winner_id,
    status: row.status,
  }]));
}

async function buildDetailPayload(env, eventId, user) {
  const eventRow = await getEventRow(env, eventId);
  if (!eventRow) throw new HttpError(404, 'Tournament not found.');
  const playerRows = await getPlayerRows(env, eventId);
  const clock = Math.floor(Date.now() / 1000);
  const isAdmin = user?.role === 'admin';
  const viewerRow = user ? playerRows.find(row => row.user_id === user.id) ?? null : null;

  const buildingLimitedDeck = eventRow.mode === 'pack' && viewerRow && viewerRow.deck_submitted_at == null;
  const showDecks = isAdmin || eventRow.status === 'completed' ||
    (eventRow.status === 'live' && eventRow.public_decks && !buildingLimitedDeck);

  const players = playerRows.map(row => ({
    userId: row.user_id,
    name: row.display_name,
    seed: row.seed,
    hasDeck: Boolean(row.deck),
    deckSubmittedAt: row.deck_submitted_at,
    ...(eventRow.mode === 'pack' ? { packsOpened: row.packs_opened } : {}),
    deck: row.deck && (showDecks || row === viewerRow) ? JSON.parse(row.deck) : null,
  }));

  let me = null;
  if (viewerRow) {
    const packs = viewerRow.packs ? JSON.parse(viewerRow.packs) : null;
    me = {
      userId: viewerRow.user_id,
      seed: viewerRow.seed,
      hasDeck: Boolean(viewerRow.deck),
      deck: viewerRow.deck ? JSON.parse(viewerRow.deck) : null,
      deckSubmittedAt: viewerRow.deck_submitted_at,
      locked: eventRow.mode === 'pack' ? Boolean(viewerRow.deck_submitted_at) : eventRow.status !== 'open',
      packsOpened: viewerRow.packs_opened,
      packCount: eventRow.pack_count,
      inventory: packs ? inventoryFromPacks(packs, viewerRow.packs_opened) : {},
    };
  }

  const bracketInput = playerRows.map(row => ({ userId: row.user_id, seed: row.seed }));
  let bracket;
  if (eventRow.status === 'open') {
    const preview = buildDoubleElimBracket(bracketInput);
    bracket = {
      ...preview,
      matches: preview.matches.map(match => ({ ...match, isPreview: true })),
    };
  } else {
    const matchRows = await getMatchRows(env, eventId);
    bracket = recomputeBracket(bracketInput, matchMapFromRows(matchRows));
  }

  return {
    isCreator: user?.id === eventRow.created_by,
    event: presentEvent({ ...eventRow, player_count: playerRows.length }, clock),
    players,
    me,
    matches: bracket.matches,
    placements: bracket.placements,
    championId: bracket.championId,
  };
}

export async function loadEventPreview(env, eventId) {
  const eventRow = await env.DB.prepare(`SELECT e.id, e.title, e.mode, e.pack_count, e.status,
      u.display_name AS host_name,
      (SELECT COUNT(*) FROM event_players p WHERE p.event_id = e.id) AS player_count
    FROM events e JOIN users u ON u.id = e.created_by WHERE e.id = ?`).bind(eventId).first();
  if (!eventRow) return null;

  let championName = null;
  let championCardPath = null;
  let catalogSha = null;
  let imageUrl = null;

  if (eventRow.status === 'completed') {
    const [playerRows, matchRows] = await Promise.all([
      getPlayerRows(env, eventId),
      getMatchRows(env, eventId),
    ]);
    const bracket = recomputeBracket(
      playerRows.map(row => ({ userId: row.user_id, seed: row.seed })),
      matchMapFromRows(matchRows),
    );
    if (bracket.championId) {
      const champ = playerRows.find(row => row.user_id === bracket.championId);
      championName = champ?.display_name || null;
      if (champ?.deck) {
        try {
          const parsed = JSON.parse(champ.deck);
          championCardPath = Object.keys(parsed?.main || {})[0] || Object.keys(parsed?.resource || {})[0] || null;
        } catch {}
      }
      if (championCardPath) {
        const head = await env.DB.prepare('SELECT sha FROM catalog_head WHERE singleton = 1').first();
        catalogSha = head?.sha || null;
        if (catalogSha) imageUrl = eventArtworkUrl(env, catalogSha, championCardPath);
      }
    }
  }

  return {
    id: eventRow.id,
    title: eventRow.title,
    mode: eventRow.mode,
    packCount: eventRow.pack_count,
    status: eventRow.status,
    hostName: eventRow.host_name ?? 'Admin',
    playerCount: eventRow.player_count ?? 0,
    championName,
    championCardPath,
    catalogSha,
    imageUrl,
  };
}

async function persistBracket(env, eventId, bracket) {
  const statements = [
    env.DB.prepare(`UPDATE events SET
      status = ?,
      completed_at = CASE WHEN ? = 'completed' THEN COALESCE(completed_at, unixepoch()) ELSE NULL END,
      updated_at = unixepoch()
      WHERE id = ?`).bind(
      bracket.completed ? 'completed' : 'live',
      bracket.completed ? 'completed' : 'live',
      eventId,
    ),
    ...bracket.matches.map(match => env.DB.prepare(`UPDATE event_matches
      SET player1_id = ?, player2_id = ?, p1_pick = ?, p2_pick = ?, winner_id = ?, status = ?, updated_at = unixepoch()
      WHERE event_id = ? AND match_id = ?`).bind(
      match.player1Id, match.player2Id, match.p1Pick, match.p2Pick, match.winnerId, match.status,
      eventId, match.matchId,
    )),
  ];
  await env.DB.batch(statements);
}

async function listEvents(env) {
  const rows = await env.DB.prepare(`SELECT e.*, u.display_name AS host_name,
      (SELECT COUNT(*) FROM event_players p WHERE p.event_id = e.id) AS player_count
    FROM events e
    JOIN users u ON u.id = e.created_by
    ORDER BY CASE e.status WHEN 'live' THEN 0 WHEN 'open' THEN 1 ELSE 2 END, e.created_at DESC
    LIMIT 50`).all();
  const clock = Math.floor(Date.now() / 1000);
  return json({ events: rows.results.map(row => presentEvent(row, clock)) });
}

async function createEvent(request, env) {
  const admin = await requireUser(request, env, { admin: true, write: true });
  const body = await bodyJson(request);
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const mode = body.mode;
  const packCount = mode === 'pack' ? (body.packCount ?? 6) : 6;
  if (!title || title.length > 80 || !MODES.has(mode) || !Number.isInteger(packCount) || packCount < 1 || packCount > 12) {
    throw new HttpError(400, 'Enter a valid title, mode, and pack count (1-12).');
  }
  const signupClosesAt = parseSignupClosesAt(body.signupClosesAt, { requireFuture: true });
  const id = randomToken();
  await env.DB.prepare(`INSERT INTO events(id, title, mode, pack_count, signup_closes_at, created_by, public_decks)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(id, title, mode, packCount, signupClosesAt, admin.id, Number(body.publicDecks === true)).run();
  const detail = await buildDetailPayload(env, id, admin);
  return json(detail, 201);
}

async function deleteEvent(request, env, eventId) {
  await requireUser(request, env, { admin: true, write: true });
  const result = await env.DB.prepare('DELETE FROM events WHERE id = ?').bind(eventId).run();
  if (result.meta.changes !== 1) throw new HttpError(404, 'Tournament not found.');
  return json({ deleted: true });
}

async function joinEvent(request, env, eventId) {
  const user = await requireUser(request, env, { write: true });
  const body = request.headers.get('Content-Type')?.split(';')[0] === 'application/json' ? await bodyJson(request, 32000) : {};
  const eventRow = await getEventRow(env, eventId);
  if (!eventRow) throw new HttpError(404, 'Tournament not found.');
  if (eventRow.status !== 'open') throw new HttpError(409, 'Tournament has already started.');
  if (isSignupsClosed(eventRow)) throw new HttpError(409, 'Signups are closed.');

  let deckJson = null;
  let deckSubmittedAt = null;
  if (body.deck !== undefined) {
    if (eventRow.mode === 'pack') throw new HttpError(409, 'Limited packs unlock once the tournament starts.');
    if (!body.deck || typeof body.deck !== 'object') throw new HttpError(400, 'Include both main and resource deck sections.');
    const { catalog } = await getLiveCatalog(env);
    const checked = validateTournamentDeck({
      mode: eventRow.mode, main: body.deck.main, resource: body.deck.resource, catalog,
    });
    if (!checked.valid) {
      return json({ error: 'Deck does not meet format rules.', errors: checked.errors }, 422);
    }
    deckJson = JSON.stringify(checked.deck);
    deckSubmittedAt = Math.floor(Date.now() / 1000);
  }

  const existing = await env.DB.prepare('SELECT user_id FROM event_players WHERE event_id = ? AND user_id = ?')
    .bind(eventId, user.id).first();
  if (existing) {
    if (deckJson) {
      await env.DB.prepare('UPDATE event_players SET deck = ?, deck_submitted_at = ? WHERE event_id = ? AND user_id = ?')
        .bind(deckJson, deckSubmittedAt, eventId, user.id).run();
    }
    return json(await buildDetailPayload(env, eventId, user));
  }

  const inserted = await env.DB.prepare(`INSERT INTO event_players(event_id, user_id, seed, deck, deck_submitted_at)
    SELECT e.id, ?,
      COALESCE((SELECT MAX(seed) FROM event_players WHERE event_id = e.id), 0) + 1,
      ?, ?
    FROM events e
    WHERE e.id = ? AND e.status = 'open' AND e.signups_closed = 0
      AND (e.signup_closes_at IS NULL OR e.signup_closes_at > unixepoch())
      AND (SELECT COUNT(*) FROM event_players WHERE event_id = e.id) < ?
    ON CONFLICT(event_id, user_id) DO NOTHING
    RETURNING user_id`)
    .bind(user.id, deckJson, deckSubmittedAt, eventId, MAX_PLAYERS).first();

  if (!inserted) {
    const again = await env.DB.prepare('SELECT user_id FROM event_players WHERE event_id = ? AND user_id = ?')
      .bind(eventId, user.id).first();
    if (!again) throw new HttpError(409, 'Signups are closed or the tournament is full.');
  }

  return json(await buildDetailPayload(env, eventId, user), inserted ? 201 : 200);
}

async function leaveEvent(request, env, eventId) {
  const user = await requireUser(request, env, { write: true });
  const eventRow = await getEventRow(env, eventId);
  if (!eventRow) throw new HttpError(404, 'Tournament not found.');
  if (eventRow.status !== 'open') throw new HttpError(409, 'Cannot leave after the tournament has started.');
  await env.DB.prepare('DELETE FROM event_players WHERE event_id = ? AND user_id = ?').bind(eventId, user.id).run();
  await recompactSeeds(env, eventId);
  return json(await buildDetailPayload(env, eventId, user));
}

async function updateEvent(request, env, eventId) {
  const admin = await requireUser(request, env, { admin: true, write: true });
  const body = await bodyJson(request);
  const eventRow = await getEventRow(env, eventId);
  if (!eventRow) throw new HttpError(404, 'Tournament not found.');
  if (eventRow.status !== 'open') throw new HttpError(409, 'Tournament setup can only be edited before starting.');

  if (typeof body.publicDecks === 'boolean') {
    if (admin.id !== eventRow.created_by) throw new HttpError(403, 'Only the creator can change deck visibility.');
    await env.DB.prepare("UPDATE events SET public_decks = ?, updated_at = unixepoch() WHERE id = ? AND status = 'open'")
      .bind(Number(body.publicDecks), eventId).run();
  }

  if (typeof body.signupsClosed === 'boolean') {
    if (body.signupsClosed) {
      await env.DB.prepare(`UPDATE events SET signups_closed = 1, updated_at = unixepoch()
        WHERE id = ? AND status = 'open'`).bind(eventId).run();
    } else {
      await env.DB.prepare(`UPDATE events SET signups_closed = 0,
        signup_closes_at = CASE WHEN signup_closes_at IS NOT NULL AND signup_closes_at <= unixepoch() THEN NULL ELSE signup_closes_at END,
        updated_at = unixepoch()
        WHERE id = ? AND status = 'open'`).bind(eventId).run();
    }
  }

  if (Object.hasOwn(body, 'signupClosesAt')) {
    const closesAt = parseSignupClosesAt(body.signupClosesAt, { requireFuture: body.signupClosesAt != null });
    await env.DB.prepare(`UPDATE events SET signup_closes_at = ?, updated_at = unixepoch()
      WHERE id = ? AND status = 'open'`).bind(closesAt, eventId).run();
  }

  if (typeof body.removeUserId === 'string') {
    const target = await env.DB.prepare('SELECT user_id FROM event_players WHERE event_id = ? AND user_id = ?')
      .bind(eventId, body.removeUserId).first();
    if (!target) throw new HttpError(404, 'Player not found in this tournament.');
    await env.DB.prepare('DELETE FROM event_players WHERE event_id = ? AND user_id = ?')
      .bind(eventId, body.removeUserId).run();
    await recompactSeeds(env, eventId);
  }

  if (body.shuffle === true) {
    const ids = (await getPlayerRows(env, eventId)).map(row => row.user_id);
    for (let i = ids.length - 1; i > 0; i -= 1) {
      const j = Math.floor(randomFraction() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    await recompactSeeds(env, eventId, ids);
  }

  if (Array.isArray(body.seeds)) {
    const current = (await getPlayerRows(env, eventId)).map(row => row.user_id);
    const currentSet = new Set(current);
    const nextSet = new Set(body.seeds);
    if (body.seeds.length !== current.length || nextSet.size !== currentSet.size
        || body.seeds.some(id => !currentSet.has(id))) {
      throw new HttpError(400, 'Seed order must include every signed-up player exactly once.');
    }
    await recompactSeeds(env, eventId, body.seeds);
  }

  return json(await buildDetailPayload(env, eventId, admin));
}

async function startEvent(request, env, eventId) {
  const admin = await requireUser(request, env, { admin: true, write: true });
  const eventRow = await getEventRow(env, eventId);
  if (!eventRow) throw new HttpError(404, 'Tournament not found.');
  if (eventRow.status !== 'open') throw new HttpError(409, 'This tournament has already started.');
  const playerRows = await getPlayerRows(env, eventId);
  if (playerRows.length < 2) throw new HttpError(409, 'At least 2 players are needed to start.');

  const bracket = buildDoubleElimBracket(playerRows.map(row => ({ userId: row.user_id, seed: row.seed })));
  const writes = await env.DB.batch([
    env.DB.prepare(`UPDATE events SET status = 'live', signups_closed = 1,
      started_at = unixepoch(), updated_at = unixepoch()
      WHERE id = ? AND status = 'open'`).bind(eventId),
    env.DB.prepare('DELETE FROM event_matches WHERE event_id = ?').bind(eventId),
    ...bracket.matches.map(match => env.DB.prepare(`INSERT INTO event_matches(
        event_id, match_id, bracket, round, position, player1_id, player2_id, p1_pick, p2_pick, winner_id, status
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?
      WHERE EXISTS (SELECT 1 FROM events WHERE id = ? AND status = 'live')`)
      .bind(eventId, match.matchId, match.bracket, match.round, match.position,
        match.player1Id, match.player2Id, match.winnerId, match.status, eventId)),
  ]);
  if (writes[0].meta.changes !== 1) throw new HttpError(409, 'This tournament has already started.');
  return json(await buildDetailPayload(env, eventId, admin));
}

async function openTournamentPack(request, env, eventId) {
  const user = await requireUser(request, env, { write: true });
  const eventRow = await getEventRow(env, eventId);
  if (!eventRow) throw new HttpError(404, 'Tournament not found.');
  if (eventRow.mode !== 'pack' || eventRow.status !== 'live') {
    throw new HttpError(409, 'Tournament packs can only be opened while a Limited tournament is live.');
  }
  let player = await env.DB.prepare('SELECT packs, packs_opened, deck_submitted_at FROM event_players WHERE event_id = ? AND user_id = ?')
    .bind(eventId, user.id).first();
  if (!player) throw new HttpError(403, 'Join this tournament before opening packs.');
  if (player.deck_submitted_at != null) throw new HttpError(409, 'Your Limited deck is already locked.');

  const { sha, catalog } = await getLiveCatalog(env);
  const cards = catalogCards(env, catalog, sha);
  if (!player.packs) {
    const rolled = Array.from({ length: eventRow.pack_count }, () => makePack(cards, randomFraction)
      .map(({ path, slotRole }) => ({ path, slotRole })));
    await env.DB.prepare(`UPDATE event_players SET packs = ?
      WHERE event_id = ? AND user_id = ? AND packs IS NULL`)
      .bind(JSON.stringify(rolled), eventId, user.id).run();
    player = await env.DB.prepare('SELECT packs, packs_opened, deck_submitted_at FROM event_players WHERE event_id = ? AND user_id = ?')
      .bind(eventId, user.id).first();
  }

  const packs = JSON.parse(player.packs);
  const index = player.packs_opened;
  if (index >= eventRow.pack_count || index >= packs.length) {
    throw new HttpError(409, 'All tournament packs have been opened.');
  }

  const byPath = new Map(cards.map(card => [card.path, card]));
  const pack = packs[index].map(({ path, slotRole }) => {
    const card = byPath.get(path);
    if (!card) throw new HttpError(409, 'A card in this pack is no longer available. Contact the tournament host.');
    return { ...card, slotRole };
  });

  const updated = await env.DB.prepare(`UPDATE event_players SET packs_opened = packs_opened + 1
    WHERE event_id = ? AND user_id = ? AND packs_opened = ? AND deck_submitted_at IS NULL
      AND EXISTS (SELECT 1 FROM events WHERE id = ? AND status = 'live')
    RETURNING packs_opened`).bind(eventId, user.id, index, eventId).first();
  if (!updated) throw new HttpError(409, 'Could not open pack. Refresh and try again.');

  return json({
    pack,
    index,
    packsOpened: updated.packs_opened,
    packCount: eventRow.pack_count,
    inventory: inventoryFromPacks(packs, updated.packs_opened),
  });
}

async function submitDeck(request, env, eventId) {
  const user = await requireUser(request, env, { write: true });
  const body = await bodyJson(request, 32000);
  if (!body.deck || typeof body.deck !== 'object' || Array.isArray(body.deck)) {
    throw new HttpError(400, 'Include both main and resource deck sections.');
  }

  const eventRow = await getEventRow(env, eventId);
  if (!eventRow) throw new HttpError(404, 'Tournament not found.');

  const player = await env.DB.prepare('SELECT packs, packs_opened, deck_submitted_at FROM event_players WHERE event_id = ? AND user_id = ?')
    .bind(eventId, user.id).first();
  if (!player) throw new HttpError(403, 'Join this tournament before submitting a deck.');

  if (eventRow.mode === 'pack') {
    if (eventRow.status !== 'live') throw new HttpError(409, 'Limited decks can only be submitted once the tournament starts.');
    if (player.deck_submitted_at != null) throw new HttpError(409, 'Your Limited deck is already locked.');
  } else if (eventRow.status !== 'open') {
    throw new HttpError(409, 'Decks locked when the tournament started.');
  }

  const { catalog } = await getLiveCatalog(env);
  const inventory = eventRow.mode === 'pack'
    ? (player.packs ? inventoryFromPacks(JSON.parse(player.packs), player.packs_opened) : {})
    : undefined;

  const checked = validateTournamentDeck({
    mode: eventRow.mode,
    main: body.deck.main,
    resource: body.deck.resource,
    catalog,
    inventory,
  });
  if (!checked.valid) {
    return json({ error: 'Deck does not meet format rules.', errors: checked.errors }, 422);
  }

  const saved = await env.DB.prepare(`UPDATE event_players SET deck = ?, deck_submitted_at = unixepoch()
    WHERE event_id = ? AND user_id = ?
      AND (? <> 'pack' OR deck_submitted_at IS NULL)
      AND EXISTS (SELECT 1 FROM events WHERE id = ? AND status = ?)
    RETURNING deck_submitted_at`).bind(
    JSON.stringify(checked.deck), eventId, user.id, eventRow.mode,
    eventId, eventRow.mode === 'pack' ? 'live' : 'open',
  ).first();
  if (!saved) throw new HttpError(409, 'Deck submissions are closed.');

  return json({ deck: checked.deck, locked: eventRow.mode === 'pack' });
}

async function reportMatch(request, env, eventId, matchId) {
  const user = await requireUser(request, env, { write: true });
  const body = await bodyJson(request);
  const eventRow = await getEventRow(env, eventId);
  if (!eventRow) throw new HttpError(404, 'Tournament not found.');
  if (eventRow.status !== 'live') throw new HttpError(409, 'Matches can only be reported while the tournament is live.');

  const playerRows = await getPlayerRows(env, eventId);
  const matchRows = await getMatchRows(env, eventId);
  const matchMap = matchMapFromRows(matchRows);
  const match = matchMap.get(matchId);
  if (!match) throw new HttpError(404, 'Match not found.');
  if (!['ready', 'disputed'].includes(match.status)) {
    throw new HttpError(409, 'This match cannot be reported right now.');
  }
  if (user.id !== match.player1Id && user.id !== match.player2Id) {
    throw new HttpError(403, 'Only a player in this match can report its winner.');
  }
  if (body.winnerId !== match.player1Id && body.winnerId !== match.player2Id) {
    throw new HttpError(400, 'Choose one of the players in this match as the winner.');
  }

  if (eventRow.mode === 'pack') {
    const p1 = playerRows.find(row => row.user_id === match.player1Id);
    const p2 = playerRows.find(row => row.user_id === match.player2Id);
    if (!p1?.deck_submitted_at || !p2?.deck_submitted_at) {
      throw new HttpError(409, 'Both players must submit their deck before reporting.');
    }
  }

  if (user.id === match.player1Id) match.p1Pick = body.winnerId;
  else match.p2Pick = body.winnerId;

  const bracket = recomputeBracket(playerRows.map(row => ({ userId: row.user_id, seed: row.seed })), matchMap);
  await persistBracket(env, eventId, bracket);
  return json(await buildDetailPayload(env, eventId, user));
}

async function resolveMatch(request, env, eventId, matchId) {
  const admin = await requireUser(request, env, { admin: true, write: true });
  const body = await bodyJson(request);
  const eventRow = await getEventRow(env, eventId);
  if (!eventRow) throw new HttpError(404, 'Tournament not found.');
  if (!['live', 'completed'].includes(eventRow.status)) {
    throw new HttpError(409, 'Matches can only be resolved after the tournament starts.');
  }

  const playerRows = await getPlayerRows(env, eventId);
  const matchRows = await getMatchRows(env, eventId);
  const matchMap = matchMapFromRows(matchRows);
  const bracketInput = playerRows.map(row => ({ userId: row.user_id, seed: row.seed }));
  const current = recomputeBracket(bracketInput, matchMap);

  const target = current.matches.find(match => match.matchId === matchId);
  if (!target) throw new HttpError(404, 'Match not found.');
  if (!target.player1Id || !target.player2Id) {
    throw new HttpError(409, 'Both players must be seated before choosing a winner.');
  }

  const winnerId = body.winnerId === null ? null : body.winnerId;
  if (winnerId !== null && winnerId !== target.player1Id && winnerId !== target.player2Id) {
    throw new HttpError(400, 'Choose a valid winner or clear the match.');
  }

  const downstream = downstreamMatchIds(current.matches, matchId);
  let affectedCount = 0;
  for (const id of downstream) {
    const m = matchMap.get(id);
    if (m && m.status !== 'bye' && (m.winnerId != null || m.p1Pick != null || m.p2Pick != null)) {
      affectedCount += 1;
    }
  }

  if (winnerId !== target.winnerId && affectedCount > 0 && body.confirmReset !== true) {
    return json({
      error: 'Changing this match will reset downstream match results.',
      requiresConfirm: true,
      affectedCount,
    }, 409);
  }

  const editable = matchMap.get(matchId);
  editable.winnerId = winnerId;
  editable.p1Pick = null;
  editable.p2Pick = null;

  if (winnerId !== target.winnerId) {
    for (const id of downstream) {
      const m = matchMap.get(id);
      if (m) {
        m.winnerId = null;
        m.p1Pick = null;
        m.p2Pick = null;
      }
    }
  }

  const nextBracket = recomputeBracket(bracketInput, matchMap);
  await persistBracket(env, eventId, nextBracket);
  return json(await buildDetailPayload(env, eventId, admin));
}

export async function eventsRoute(request, env, url) {
  const path = url.pathname;
  if (path === '/api/events') {
    if (request.method === 'GET') return listEvents(env);
    if (request.method === 'POST') return createEvent(request, env);
    throw new HttpError(405, 'Use GET or POST.');
  }

  const matchRoute = /^\/api\/events\/([a-f0-9]{64})\/matches\/([A-Za-z0-9-]+)\/(report|resolve)$/.exec(path);
  if (matchRoute) {
    if (request.method !== 'POST') throw new HttpError(405, 'Use POST for match actions.');
    const [, eventId, matchId, action] = matchRoute;
    return action === 'resolve'
      ? resolveMatch(request, env, eventId, matchId)
      : reportMatch(request, env, eventId, matchId);
  }

  const packRoute = /^\/api\/events\/([a-f0-9]{64})\/packs\/open$/.exec(path);
  if (packRoute) {
    if (request.method !== 'POST') throw new HttpError(405, 'Use POST to open a tournament pack.');
    return openTournamentPack(request, env, packRoute[1]);
  }

  const eventRoute = /^\/api\/events\/([a-f0-9]{64})(?:\/(join|leave|start|deck))?$/.exec(path);
  if (!eventRoute) return undefined;
  const [, eventId, action] = eventRoute;

  if (!action) {
    if (request.method === 'GET') return json(await buildDetailPayload(env, eventId, await session(request, env)));
    if (request.method === 'PATCH') return updateEvent(request, env, eventId);
    if (request.method === 'DELETE') return deleteEvent(request, env, eventId);
    throw new HttpError(405, 'Method not allowed.');
  }
  if (action === 'join' && request.method === 'POST') return joinEvent(request, env, eventId);
  if (action === 'leave' && request.method === 'POST') return leaveEvent(request, env, eventId);
  if (action === 'start' && request.method === 'POST') return startEvent(request, env, eventId);
  if (action === 'deck' && request.method === 'PUT') return submitDeck(request, env, eventId);
  throw new HttpError(405, 'Method not allowed.');
}
