import { makePack } from '../packs/src/pack.js';
import { validateTournamentDeck } from '../shared/deck-rules.js';
import { bodyJson, digest, requireUser } from './auth.js';
import { HttpError, json } from './http.js';
import { eventArtworkUrl } from './catalog.js';

const eventPath = /^\/api\/events\/([a-f0-9]{64})\/(packs(?:\/(\d+)\/open)?|submission)$/;
const encoder = new TextEncoder();

function inventoryFrom(packs) {
  const inventory = {};
  for (const pack of packs) for (const card of pack) {
    if (card?.path) inventory[card.path] = (inventory[card.path] || 0) + 1;
  }
  return inventory;
}

function packCount(settings) {
  const value = Number(settings?.pack_count ?? 6);
  if (!Number.isInteger(value) || value < 1 || value > 6) throw new HttpError(409, 'This event has an invalid pack count.');
  return value;
}

async function verifyTokenFor(eventId, userId, env) {
  if (!env.RECEIPT_TOKEN_KEY || env.RECEIPT_TOKEN_KEY.length < 32) {
    throw new HttpError(503, 'Submission receipts are temporarily unavailable.');
  }
  const key = await crypto.subtle.importKey('raw', encoder.encode(env.RECEIPT_TOKEN_KEY),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`atlas-verify-v1:${eventId}:${userId}`));
  return Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function eventFor(env, eventId) {
  const row = await env.DB.prepare(`SELECT e.*, v.catalog FROM events e
    JOIN catalog_versions v ON v.sha = e.catalog_sha WHERE e.id = ?`).bind(eventId).first();
  if (!row) throw new HttpError(404, 'Event not found.');
  let settings;
  let catalog;
  try { settings = JSON.parse(row.settings); catalog = JSON.parse(row.catalog); }
  catch { throw new HttpError(503, 'Event data is unavailable.'); }
  return { ...row, settings, catalog };
}

async function entrantFor(env, eventId, userId) {
  const entrant = await env.DB.prepare(`SELECT status FROM entrants WHERE event_id = ? AND user_id = ?`)
    .bind(eventId, userId).first();
  if (entrant?.status !== 'checked_in') throw new HttpError(403, 'You are not a checked-in entrant in this event.');
  return entrant;
}

async function allocationFor(env, event, userId) {
  let allocation = await env.DB.prepare(`SELECT ordered_packs, counts, digest, opened_count FROM allocations
    WHERE event_id = ? AND user_id = ?`).bind(event.id, userId).first();
  if (allocation) return allocation;
  if (event.mode !== 'pack' || event.status !== 'building' || event.build_deadline <= Math.floor(Date.now() / 1000)) {
    throw new HttpError(409, 'Pack allocation is not available.');
  }
  const count = packCount(event.settings);
  const cards = catalogCards(env, event.catalog, event.catalog_sha);
  const entropy = crypto.getRandomValues(new Uint32Array(count * 20));
  let offset = 0;
  const random = () => entropy[offset++] / 0x100000000;
  const packs = Array.from({ length: count }, () => makePack(cards, random));
  const orderedPacks = JSON.stringify(packs);
  const counts = inventoryFrom(packs);
  const countsJson = JSON.stringify(counts);
  const allocationDigest = await digest(JSON.stringify([event.id, userId, event.catalog_sha, orderedPacks, countsJson]));
  await env.DB.prepare(`INSERT OR IGNORE INTO allocations(event_id, user_id, ordered_packs, counts, digest)
    SELECT ?, ?, ?, ?, ? FROM events e JOIN entrants n ON n.event_id = e.id AND n.user_id = ?
    WHERE e.id = ? AND e.status = 'building' AND e.build_deadline > unixepoch()
      AND e.mode = 'pack' AND n.status = 'checked_in' AND e.revision = ?`)
    .bind(event.id, userId, orderedPacks, countsJson, allocationDigest, userId, event.id, event.revision).run();
  allocation = await env.DB.prepare(`SELECT ordered_packs, counts, digest, opened_count FROM allocations
    WHERE event_id = ? AND user_id = ?`).bind(event.id, userId).first();
  if (!allocation) throw new HttpError(409, 'Pack allocation is not available.');
  return allocation;
}

function catalogCards(env, catalog, sha) {
  const decks = Object.values(catalog?.decks || {}).flat().map(card => ({ ...card, resource: false }));
  const resources = (Array.isArray(catalog?.resources) ? catalog.resources : []).map(card => ({
    ...card, resource: true, corpse: card.resourceType === 'peculiar',
  }));
  return [...decks, ...resources].map(card => ({
    ...card, key: card.path, url: eventArtworkUrl(env, sha, card.path),
    back: eventArtworkUrl(env, sha, card.resource ? 'resback.png' : 'mainback.png'),
  }));
}

function openedPacks(allocation) {
  const packs = JSON.parse(allocation.ordered_packs);
  return packs.slice(0, allocation.opened_count);
}

export async function eventDeckEntrantData(eventId, userId, env, eventMode) {
  const entrant = await env.DB.prepare(`SELECT status FROM entrants WHERE event_id = ? AND user_id = ?`)
    .bind(eventId, userId).first();
  if (!entrant) return null;
  const row = await env.DB.prepare(`SELECT revision, lists, digest, submitted_at FROM submissions
    WHERE event_id = ? AND user_id = ?`).bind(eventId, userId).first();
  let progress = { packsOpened: 0, inventory: {}, lastPack: null };
  if (eventMode === 'pack' && ['registered', 'checked_in'].includes(entrant.status)) {
    const allocation = await env.DB.prepare(`SELECT ordered_packs, counts, digest, opened_count FROM allocations
      WHERE event_id = ? AND user_id = ?`).bind(eventId, userId).first();
    if (allocation) {
      const packs = openedPacks(allocation);
      progress = { packsOpened: allocation.opened_count, inventory: inventoryFrom(packs), lastPack: packs.at(-1) || null };
    }
  }
  const verifyToken = row ? await verifyTokenFor(eventId, userId, env) : null;
  return { entrant: { status: entrant.status, ...progress },
    submission: row ? { revision: row.revision, deck: JSON.parse(row.lists), submittedAt: row.submitted_at,
      digest: row.digest, verifyUrl: `${env.APP_ORIGIN}/verify/${verifyToken}` } : null };
}

async function allocation(request, env, eventId) {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST to prepare packs.');
  const user = await requireUser(request, env, { write: true });
  const event = await eventFor(env, eventId);
  await entrantFor(env, eventId, user.id);
  const record = await allocationFor(env, event, user.id);
  const packs = openedPacks(record);
  return json({ packsOpened: record.opened_count, packCount: JSON.parse(record.ordered_packs).length,
    inventory: inventoryFrom(packs), lastPack: packs.at(-1) || null });
}

async function openPack(request, env, eventId, packIndex) {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST to open a pack.');
  const index = Number(packIndex);
  if (!Number.isSafeInteger(index) || index < 0 || index > 5) throw new HttpError(404, 'Pack not found.');
  const user = await requireUser(request, env, { write: true });
  const event = await eventFor(env, eventId);
  await entrantFor(env, eventId, user.id);
  const record = await allocationFor(env, event, user.id);
  const packs = JSON.parse(record.ordered_packs);
  if (index >= packs.length) throw new HttpError(404, 'Pack not found.');
  if (index > record.opened_count) throw new HttpError(409, 'Open the next pack first.');
  if (index === record.opened_count) {
    await env.DB.prepare(`UPDATE allocations SET opened_count = opened_count + 1
      WHERE event_id = ? AND user_id = ? AND opened_count = ?
        AND EXISTS (SELECT 1 FROM events WHERE id = ? AND status = 'building' AND build_deadline > unixepoch() AND revision = ?)
        AND EXISTS (SELECT 1 FROM entrants WHERE event_id = ? AND user_id = ? AND status = 'checked_in')`)
      .bind(eventId, user.id, index, eventId, event.revision, eventId, user.id).run();
  }
  const latest = await env.DB.prepare('SELECT ordered_packs, opened_count FROM allocations WHERE event_id = ? AND user_id = ?')
    .bind(eventId, user.id).first();
  if (!latest || latest.opened_count <= index) throw new HttpError(409, 'Pack opening is no longer available.');
  const granted = JSON.parse(latest.ordered_packs).slice(0, latest.opened_count);
  return json({ pack: packs[index], index, openedCount: latest.opened_count, inventory: inventoryFrom(granted) });
}

async function saveSubmission(request, env, eventId) {
  if (request.method !== 'PUT') throw new HttpError(405, 'Use PUT to submit a deck.');
  const user = await requireUser(request, env, { write: true });
  const body = await bodyJson(request, 32000);
  if (!Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0 || !body.deck || typeof body.deck !== 'object') {
    throw new HttpError(400, 'Include the current submission revision and both deck sections.');
  }
  const event = await eventFor(env, eventId);
  await entrantFor(env, eventId, user.id);
  if (!['normal', 'pack', 'anarchy'].includes(event.mode)) throw new HttpError(409, 'Event mode is unavailable.');
  let inventory;
  if (event.mode === 'pack') {
    const allocation = await env.DB.prepare(`SELECT ordered_packs, opened_count FROM allocations WHERE event_id = ? AND user_id = ?`)
      .bind(eventId, user.id).first();
    inventory = allocation ? inventoryFrom(openedPacks(allocation)) : {};
  }
  const checked = validateTournamentDeck({ mode: event.mode, main: body.deck.main, resource: body.deck.resource,
    catalog: event.catalog, inventory });
  if (!checked.valid) return json({ error: 'The submitted deck does not meet the event rules.', errors: checked.errors }, 422);
  const lists = JSON.stringify(checked.deck);
  const payload = JSON.stringify([event.id, user.id, event.rules_version, event.catalog_sha, checked.deck.main, checked.deck.resource]);
  const submissionDigest = await digest(payload);
  const previous = await env.DB.prepare(`SELECT revision, lists, digest, submitted_at FROM submissions WHERE event_id = ? AND user_id = ?`)
    .bind(eventId, user.id).first();
  const verifyToken = await verifyTokenFor(event.id, user.id, env);
  const verifyTokenHash = await digest(verifyToken);
  if (previous?.digest === submissionDigest) return submissionResult(event, previous, checked.deck, verifyToken, env.APP_ORIGIN);
  if (previous?.revision !== undefined && body.expectedRevision !== previous.revision) throw new HttpError(409, 'This submission changed in another tab. Reload before submitting again.');
  if ((previous?.revision || 0) !== body.expectedRevision) throw new HttpError(409, 'This submission changed in another tab. Reload before submitting again.');
  const nextRevision = body.expectedRevision + 1;
  const statement = previous
    ? env.DB.prepare(`UPDATE submissions SET revision = ?, lists = ?, digest = ?, verify_token_hash = ?, submitted_at = unixepoch()
        WHERE event_id = ? AND user_id = ? AND revision = ? AND EXISTS (
          SELECT 1 FROM events e JOIN entrants n ON n.event_id=e.id AND n.user_id=submissions.user_id
          WHERE e.id=submissions.event_id AND e.status='building' AND e.build_deadline > unixepoch()
            AND n.status = 'checked_in' AND e.revision = ?) RETURNING revision, lists, digest, submitted_at`)
      .bind(nextRevision, lists, submissionDigest, verifyTokenHash, eventId, user.id, body.expectedRevision, event.revision)
    : env.DB.prepare(`INSERT INTO submissions(event_id, user_id, revision, lists, digest, verify_token_hash, submitted_at)
        SELECT ?, ?, 1, ?, ?, ?, unixepoch() FROM events e JOIN entrants n ON n.event_id=e.id AND n.user_id=?
        WHERE e.id=? AND e.status='building' AND e.build_deadline > unixepoch()
          AND n.status = 'checked_in' AND e.revision = ? AND NOT EXISTS (
            SELECT 1 FROM submissions WHERE event_id=? AND user_id=?)
        RETURNING revision, lists, digest, submitted_at`)
      .bind(eventId, user.id, lists, submissionDigest, verifyTokenHash, user.id, eventId, event.revision, eventId, user.id);
  const saved = await statement.first();
  if (!saved) {
    const winner = await env.DB.prepare(`SELECT revision, lists, digest, submitted_at FROM submissions WHERE event_id = ? AND user_id = ?`)
      .bind(eventId, user.id).first();
    if (winner?.digest === submissionDigest) return submissionResult(event, winner, checked.deck, verifyToken, env.APP_ORIGIN);
    throw new HttpError(409, 'Deck submissions are closed or changed in another tab.');
  }
  return submissionResult(event, saved, checked.deck, verifyToken, env.APP_ORIGIN);
}

function submissionResult(event, record, deck, verifyToken, origin) {
  const submittedAt = record.submitted_at;
  const receipt = { eventId: event.id, rulesVersion: event.rules_version,
    catalogSha: event.catalog_sha, digest: record.digest, submittedAt,
    verifyUrl: `${origin}/verify/${verifyToken}` };
  return json({ submission: { revision: record.revision, deck, submittedAt, digest: record.digest }, receipt });
}

async function verifyReceipt(token, env) {
  if (!/^[a-f0-9]{64}$/.test(token)) throw new HttpError(404, 'Verification record not found.');
  const record = await env.DB.prepare(`SELECT e.id AS event_id, e.mode, e.status AS event_status, e.settings,
      e.rules_version, e.catalog_sha, n.public_name, s.revision, s.lists, s.digest, s.submitted_at
    FROM submissions s JOIN events e ON e.id=s.event_id JOIN entrants n ON n.event_id=s.event_id AND n.user_id=s.user_id
    WHERE s.verify_token_hash = ?`).bind(await digest(token)).first();
  if (!record) throw new HttpError(404, 'Verification record not found.');
  const settings = JSON.parse(record.settings);
  const reveal = settings.deck_reveal_policy === 'public'
    || (settings.deck_reveal_policy === 'after_event' && record.event_status === 'completed');
  return json({ verified: true, event: { id: record.event_id, title: settings.title, mode: record.mode,
      status: record.event_status, rulesVersion: record.rules_version, catalogSha: record.catalog_sha },
    entrant: { name: record.public_name },
    submission: { revision: record.revision, submittedAt: record.submitted_at, digest: record.digest,
      ...(reveal ? { deck: JSON.parse(record.lists), revealed: true } : { revealed: false }) } });
}

export async function eventDecksRoute(request, env, url) {
  const verifyMatch = /^\/api\/verify\/([^/]+)$/.exec(url.pathname);
  if (verifyMatch) {
    if (request.method !== 'GET') throw new HttpError(405, 'Use GET to verify a receipt.');
    return verifyReceipt(verifyMatch[1], env);
  }
  const match = eventPath.exec(url.pathname);
  if (!match) return undefined;
  const [, eventId, action, packIndex] = match;
  if (action === 'packs' && !packIndex) return allocation(request, env, eventId);
  if (action.startsWith('packs/') && packIndex) return openPack(request, env, eventId, packIndex);
  if (action === 'submission') return saveSubmission(request, env, eventId);
  throw new HttpError(405, 'This event action is not available.');
}
