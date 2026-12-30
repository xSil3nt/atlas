import { bodyJson, requireUser } from './auth.js';
import { HttpError, json } from './http.js';
import { pathKey } from './card-paths.js';
import { syncCatalog } from './catalog.js';
import { advanceCardRef, ATLAS_COMMITTER, createInstallationToken, isCommitOnBranch, prepareCardCommit, readCardFile, readCardHead, readCardTreePaths } from './card-git.js';
import { inspectPng, validateCardCatalog, validateCardPath } from '../shared/card-editor-validation.js';
import { buildCardCatalog } from '../shared/catalog.js';
import { catalogFrom } from '../packs/src/pack.js';
import { pinnedCardUrl } from '../shared/cards-source.js';

const conflict = (message = 'Queue changed. Refresh the editor before continuing.') => {
  throw new HttpError(409, message);
};
const unlocked = 'version NOT IN (SELECT value FROM card_batches, json_each(versions) WHERE actor = ?)';
const fields = 'id, version, original, card, base_sha, art IS NOT NULL AS hasArt';
const unpack = row => ({ ...row, original: JSON.parse(row.original), card: JSON.parse(row.card) });

async function list(db, actor) {
  const [rows, others, batches] = await db.batch([
    db.prepare(`SELECT ${fields} FROM card_drafts WHERE actor = ? ORDER BY rowid`).bind(actor),
    db.prepare('SELECT source, target FROM card_drafts WHERE actor != ?').bind(actor),
    db.prepare('SELECT id, versions, commits FROM card_batches WHERE actor = ?').bind(actor),
  ]);
  const batch = batches.results[0] ?? null;
  return json({
    drafts: rows.results.map(unpack),
    busy: others.results.flatMap(row => [row.source, row.target]),
    batch: batch && { id: batch.id, versions: JSON.parse(batch.versions), done: JSON.parse(batch.commits).length },
  });
}

async function save(db, actor, body) {
  const { card, original, baseSha, art = null, version = null } = body;
  if (!/^[a-f0-9]{40}$/.test(baseSha) || (!card && !original) || card === undefined || original === undefined) throw new HttpError(400, 'Invalid draft.');
  for (const item of [card, original].filter(Boolean)) {
    const errors = [...validateCardPath(item.path), ...validateCardCatalog({ cards: [item] }, { partial: true })];
    if (errors.length) throw new HttpError(422, errors[0]);
  }
  if (art !== null) {
    try { inspectPng(Uint8Array.from(atob(art), c => c.charCodeAt(0))); }
    catch { throw new HttpError(422, 'Choose a valid PNG up to 1 MB.'); }
  }
  // The browser can retry the same write after losing its response.
  if (body.revision !== undefined) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(body.revision)) throw new HttpError(400, 'Invalid draft revision.');
    if (await db.prepare('SELECT 1 FROM card_drafts WHERE actor=? AND version=?').bind(actor, body.revision).first()) return list(db, actor);
  }
  const source = pathKey((original || card).path);
  const target = pathKey((card || original).path);
  const prior = version && await db.prepare(`SELECT ${fields} FROM card_drafts WHERE actor = ? AND version = ?`).bind(actor, version).first();
  if (version && (!prior || prior.original !== JSON.stringify(original) || prior.base_sha !== baseSha)) conflict();
  if (card && original?.path !== card.path && !art && !prior?.hasArt) throw new HttpError(422, 'Choose artwork for this card.');
  if (card && original?.path !== card.path && await db.prepare('SELECT 1 FROM retired_card_paths WHERE path_key = ?').bind(target).first()) {
    throw new HttpError(422, 'This artwork path has been retired. Choose a new one.');
  }
  const id = prior?.id ?? crypto.randomUUID();
  const next = body.revision ?? crypto.randomUUID();
  const available = 'NOT EXISTS (SELECT 1 FROM card_drafts WHERE actor = ? AND id != ? AND (source IN (?, ?) OR target IN (?, ?)))';
  const paths = [actor, id, source, target, source, target];
  const result = prior
    ? await db.prepare(`UPDATE card_drafts SET version=?, card=?, art=coalesce(?, art), source=?, target=?
        WHERE actor=? AND version=? AND ${unlocked} AND ${available}`)
      .bind(next, JSON.stringify(card), art, source, target, actor, version, actor, ...paths).run()
    : await db.prepare(`INSERT INTO card_drafts(actor,id,version,base_sha,original,card,art,source,target)
        SELECT ?,?,?,?,?,?,?,?,? WHERE ${available}`)
      .bind(actor, id, next, baseSha, JSON.stringify(original), JSON.stringify(card), art, source, target, ...paths).run();
  if (!result.meta.changes) conflict('This card is already queued or publishing. Refresh and review the queue.');
  return list(db, actor);
}

async function start(env, actor, versions, currentMetadata) {
  if (!Array.isArray(versions) || !versions.length || new Set(versions).size !== versions.length) conflict();
  const token = (await createInstallationToken(env)).token;
  const base = await readCardHead(token);
  const metadata = await currentMetadata(token, base);
  const paths = await readCardTreePaths(token, base);
  if (metadata.cards.some(c => !paths.has(c.path))) throw new HttpError(422, 'Catalog artwork is missing.');
  const id = crypto.randomUUID();
  const snapshot = JSON.stringify(versions);
  const result = await env.DB.prepare(`INSERT OR IGNORE INTO card_batches(actor,id,versions,base_sha,metadata)
    SELECT ?,?,?,?,? WHERE (SELECT count(*) FROM card_drafts WHERE actor=? AND version IN (SELECT value FROM json_each(?)))=?`)
    .bind(actor, id, snapshot, base, JSON.stringify(metadata), actor, snapshot, versions.length).run();
  if (!result.meta.changes) conflict();
  return json({ id, done: 0 });
}

async function step(env, user, id, resolveCommitAuthor) {
  const db = env.DB;
  const actor = user.id;
  const batch = await db.prepare('SELECT * FROM card_batches WHERE actor=? AND id=?').bind(actor, id).first();
  if (!batch) conflict();
  const versions = JSON.parse(batch.versions);
  const commits = JSON.parse(batch.commits);
  const token = (await createInstallationToken(env)).token;
  if (commits.length === versions.length) return finish(env, actor, batch, commits, token);
  const row = await db.prepare('SELECT * FROM card_drafts WHERE actor=? AND version=?').bind(actor, versions[commits.length]).first();
  if (!row) conflict();
  const { original, card, art } = unpack(row);
  const metadata = JSON.parse(batch.metadata);
  const index = metadata.cards.findIndex(item => item.path === original?.path);
  const name = (card || original).name;
  if (original && JSON.stringify(metadata.cards[index]) !== row.original) conflict(`${name} changed on GitHub. Review the latest card before publishing.`);
  if (card && metadata.cards.some((item, i) => i !== index && pathKey(item.path) === row.target)) conflict(`${name} uses an existing artwork path.`);
  const remove = original && original.path !== card?.path;
  if (original && (remove || art) && batch.base_sha !== row.base_sha) {
    const [old, current] = await Promise.all([row.base_sha, batch.base_sha].map(sha => readCardFile(token, original.path, sha)));
    if (old.sha !== current.sha) conflict(`Artwork for ${name} changed. Review it before publishing.`);
  }
  if (card && original?.path !== card.path) {
    if (await db.prepare('SELECT 1 FROM retired_card_paths WHERE path_key=?').bind(row.target).first()) conflict('Artwork path retired.');
    const paths = await readCardTreePaths(token, batch.base_sha);
    if ([...paths].some(path => pathKey(path) === row.target)) conflict('Choose an unused artwork path.');
  }
  if (!original) metadata.cards.push(card);
  else metadata.cards.splice(index, 1, ...(card ? [card] : []));
  const errors = validateCardCatalog(metadata);
  if (errors.length) throw new HttpError(422, errors[0]);
  catalogFrom(buildCardCatalog(metadata, path => pinnedCardUrl(batch.base_sha, path)));
  const changes = [{ path: 'metadata.json', content: JSON.stringify(metadata, null, 2) }];
  if (remove) changes.push({ path: original.path, content: null });
  if (card && art) changes.push({ path: card.path, value: { contentBase64: art } });
  const { commitSha } = await prepareCardCommit({
    token, expectedHead: batch.base_sha, baseSha: commits.at(-1)?.sha ?? batch.base_sha,
    changes, message: `${!original ? 'Add' : card ? 'Update' : 'Remove'} ${name}`.slice(0, 120),
    author: await resolveCommitAuthor(env, user),
    committer: { name: env.GITHUB_BOT_NAME || ATLAS_COMMITTER.name, email: env.GITHUB_BOT_EMAIL || ATLAS_COMMITTER.email },
  });
  commits.push({ sha: commitSha, retired: remove ? original.path : null, to: card?.path ?? null });
  const result = await db.prepare('UPDATE card_batches SET metadata=?, commits=? WHERE actor=? AND id=? AND commits=?')
    .bind(JSON.stringify(metadata), JSON.stringify(commits), actor, id, batch.commits).run();
  if (!result.meta.changes) conflict();
  return json({ id, done: commits.length });
}

async function finish(env, actor, batch, commits, token) {
  const tip = commits.at(-1).sha;
  const head = await readCardHead(token);
  // A lost response after the ref update must never publish the batch twice.
  if (head === batch.base_sha) await advanceCardRef(token, tip);
  else if (head !== tip && !(await isCommitOnBranch(token, tip, head))) {
    await env.DB.prepare('DELETE FROM card_batches WHERE actor=? AND id=?').bind(actor, batch.id).run();
    conflict('The catalog changed. Publish again to check your edits against the latest version.');
  }
  const db = env.DB;
  const statements = [];
  commits.forEach(({ sha, retired, to }, index) => {
    if (retired) statements.push(db.prepare('INSERT OR IGNORE INTO retired_card_paths(path_key,path,moved_to,candidate_sha) VALUES (?,?,?,?)')
      .bind(pathKey(retired), retired, to, sha));
    statements.push(db.prepare(`INSERT OR IGNORE INTO audit(id,actor,action,subject,details) VALUES (?,?,'card_catalog_commit',?,?)`)
      .bind(`${batch.id}-${index}`, actor, sha, JSON.stringify({ operationId: batch.id, baseSha: commits[index - 1]?.sha ?? batch.base_sha, commitSha: sha })));
  });
  statements.push(db.prepare('DELETE FROM card_drafts WHERE actor=? AND version IN (SELECT value FROM json_each(?))').bind(actor, batch.versions),
    db.prepare('DELETE FROM card_batches WHERE actor=? AND id=?').bind(actor, batch.id));
  await db.batch(statements);
  let synced = false;
  try { synced = (await syncCatalog(env, { force: true, token })).sha === (head === batch.base_sha ? tip : head); }
  catch { /* The normal catalog refresh can retry independently. */ }
  return json({ published: true, headSha: tip, synced, metadata: JSON.parse(batch.metadata) });
}

export async function queueRoute(request, env, url, { currentMetadata, resolveCommitAuthor }) {
  if (!['GET', 'POST'].includes(request.method)) throw new HttpError(405, 'Use GET or POST.');
  const user = await requireUser(request, env, { admin: true, write: request.method === 'POST' });
  const actor = user.id;
  const db = env.DB;
  if (request.method === 'GET') {
    const version = url.searchParams.get('art');
    if (!version) return list(db, actor);
    const row = await db.prepare('SELECT art FROM card_drafts WHERE actor=? AND version=?').bind(actor, version).first();
    if (!row?.art) throw new HttpError(404, 'Draft image unavailable.');
    return new Response(Uint8Array.from(atob(row.art), c => c.charCodeAt(0)), {
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
    });
  }
  const body = await bodyJson(request, 1600000);
  if (body.action === 'save') return save(db, actor, body);
  if (body.action === 'undo') {
    const result = await db.prepare(`DELETE FROM card_drafts WHERE actor=? AND version=? AND ${unlocked}`)
      .bind(actor, body.version, actor).run();
    if (!result.meta.changes) conflict();
    return list(db, actor);
  }
  if (body.action === 'cancel') {
    const result = await db.prepare('DELETE FROM card_batches WHERE actor=? AND id=? AND json_array_length(commits)<json_array_length(versions)')
      .bind(actor, body.id).run();
    if (!result.meta.changes) conflict();
    return list(db, actor);
  }
  try {
    if (body.action === 'start') return await start(env, actor, body.versions, currentMetadata);
    if (body.action === 'step') return await step(env, user, body.id, resolveCommitAuthor);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.error('Card publish failed', body.action, error.status, error.message);
    if (error.currentSha) conflict('Catalog changed. Cancel this batch and publish again.');
    throw new HttpError(502, `Publish interrupted${error.status ? ' (GitHub ' + error.status + ')' : ''}. Resume to retry.`);
  }
  throw new HttpError(400, 'Unknown queue action.');
}
