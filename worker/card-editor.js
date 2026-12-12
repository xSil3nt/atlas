import { buildCardCatalog } from '../api/cards.js';
import { catalogFrom } from '../packs/src/pack.js';
import { pinnedCardUrl } from '../shared/cards-source.js';
import { validateCardCatalog, validateCardChanges, inspectPng, validateCardPath } from '../shared/card-editor-validation.js';
import { advanceCardRef, createInstallationToken, createCardBlob, isCommitOnBranch, prepareCardCommit, readCardFile, readCardHead, readCardTreePaths } from './card-git.js';
import { bodyJson, digest, requireUser } from './auth.js';
import { HttpError, json, readBytes } from './http.js';
import { syncCatalog } from './catalog.js';
import { cardPathChanges, pathKey } from './card-paths.js';

const operationPattern = /^[a-zA-Z0-9_-]{1,100}$/;
const shaPattern = /^[a-f0-9]{40}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const decoder = new TextDecoder('utf-8', { fatal: true });

function decodeGitFile(file) {
  if (!file || typeof file.content !== 'string' || file.encoding !== 'base64') throw new HttpError(502, 'Could not read the card catalogue.');
  const clean = file.content.replace(/\s/g, '');
  try {
    const binary = atob(clean);
    return Uint8Array.from(binary, char => char.charCodeAt(0));
  } catch {
    throw new HttpError(502, 'Could not read the card catalogue.');
  }
}

function decodeTextFile(file) {
  try { return decoder.decode(decodeGitFile(file)); }
  catch { throw new HttpError(502, 'Could not read the card catalogue.'); }
}

async function currentMetadata(token, sha) {
  const file = await readCardFile(token, 'metadata.json', sha);
  let metadata;
  try { metadata = JSON.parse(decodeTextFile(file)); }
  catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(422, 'The current metadata file is invalid JSON.');
  }
  return metadata;
}

async function head(token) {
  const sha = await readCardHead(token);
  if (!shaPattern.test(sha ?? '')) throw new HttpError(502, 'Could not read the card repository revision.');
  return sha;
}

async function getEditor(request, env) {
  if (request.method !== 'GET') throw new HttpError(405, 'Use GET to load the card editor.', { Allow: 'GET' });
  await requireUser(request, env, { admin: true });
  const token = (await createInstallationToken(env)).token;
  const sha = await head(token);
  const metadata = await currentMetadata(token, sha);
  assertValid(validateCardCatalog(metadata));
  const refs = await publishedDeckReferences(env, metadata.cards.map(card => card.path));
  return json({ headSha: sha, metadata, paths: metadata.cards.map(card => card.path), ...refs });
}

function assertValid(errors) {
  if (errors?.length) throw new HttpError(422, errors.slice(0, 8).join(' '));
}

async function publishedDeckReferences(env, paths) {
  const wanted = new Set(paths);
  const references = Object.fromEntries(paths.map(path => [path, []]));
  const rows = await env.DB.prepare(`SELECT id, name, visibility, revision, contents, casual_pool
    FROM decks WHERE visibility IN ('public', 'unlisted') AND archived_at IS NULL
    ORDER BY updated_at DESC, id LIMIT 2501`).all();
  const decks = rows.results ?? [];
  const complete = decks.length <= 2500;
  for (const deck of decks.slice(0, 2500)) {
    let sections;
    try { sections = [JSON.parse(deck.contents), JSON.parse(deck.casual_pool)]; }
    catch { continue; }
    const used = new Set();
    for (const value of sections) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const pools = [value.main, value.resource, value];
      for (const pool of pools) {
        if (!pool || typeof pool !== 'object' || Array.isArray(pool)) continue;
        for (const [path, count] of Object.entries(pool)) {
          if (wanted.has(path) && Number.isSafeInteger(count) && count > 0) used.add(path);
        }
      }
    }
    for (const path of used) references[path].push({ id: deck.id, name: deck.name, visibility: deck.visibility, revision: deck.revision });
  }
  return { publishedDeckReferences: references, publishedDeckReferencesComplete: complete };
}

async function uploadImage(request, env) {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST to upload card art.', { Allow: 'POST' });
  if (request.headers.get('Origin') !== env.APP_ORIGIN) throw new HttpError(403, 'Open Atlas to upload card art.');
  const user = await requireUser(request, env, { admin: true, write: true });
  await env.DB.prepare('DELETE FROM card_editor_operations WHERE actor = ? AND expires_at < unixepoch() - 2592000').bind(user.id).run();
  const operationId = request.headers.get('X-Atlas-Operation') ?? '';
  const baseSha = request.headers.get('X-Atlas-Base-Sha') ?? '';
  const path = request.headers.get('X-Atlas-Path') ?? '';
  const expectedHash = request.headers.get('X-Atlas-SHA256') ?? '';
  if (!operationPattern.test(operationId) || !shaPattern.test(baseSha) || !hashPattern.test(expectedHash)) {
    throw new HttpError(400, 'The upload operation details are invalid.');
  }
  assertValid(validateCardPath(path, []));
  if (request.headers.get('Content-Type') !== 'image/png') throw new HttpError(415, 'Card art must be a PNG image.');
  const bytes = await readBytes(request, 1024 * 1024);
  try { inspectPng(bytes); } catch { throw new HttpError(422, 'The image must be a valid PNG under 1 MiB.'); }
  const actualHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
  if (actualHash !== expectedHash) throw new HttpError(422, 'The uploaded image checksum does not match.');

  const existing = await env.DB.prepare('SELECT base_sha, status, expires_at, result FROM card_editor_operations WHERE actor = ? AND operation_id = ?')
    .bind(user.id, operationId).first();
  if (existing && (existing.expires_at <= Date.now() / 1000 || existing.base_sha !== baseSha || existing.status !== 'uploading'
    || (existing.result && existing.result !== '{"kind":"editor"}'))) throw new HttpError(409, 'This operation is expired or already being saved. Start a new save.');
  await env.DB.prepare(`INSERT INTO card_editor_operations(actor, operation_id, base_sha, status, result)
    VALUES (?, ?, ?, 'uploading', '{"kind":"editor"}') ON CONFLICT(actor, operation_id) DO NOTHING`)
    .bind(user.id, operationId, baseSha).run();
  await env.DB.prepare(`UPDATE card_editor_operations SET result = '{"kind":"editor"}'
    WHERE actor = ? AND operation_id = ? AND result IS NULL AND status = 'uploading'`).bind(user.id, operationId).run();
  const count = await env.DB.prepare('SELECT count(*) AS count FROM card_editor_uploads WHERE actor = ? AND operation_id = ?')
    .bind(user.id, operationId).first();
  const samePath = await env.DB.prepare('SELECT 1 AS found FROM card_editor_uploads WHERE actor = ? AND operation_id = ? AND path = ?')
    .bind(user.id, operationId, path).first();
  if (!samePath && count?.count >= 20) throw new HttpError(413, 'An operation can include at most 20 images.');

  const token = (await createInstallationToken(env)).token;
  const blobSha = await createCardBlob(token, bytes);
  await env.DB.prepare(`INSERT INTO card_editor_uploads(actor, operation_id, path, sha256, blob_sha)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(actor, operation_id, path) DO UPDATE SET
    sha256 = excluded.sha256, blob_sha = excluded.blob_sha, created_at = unixepoch()`)
    .bind(user.id, operationId, path, actualHash, blobSha).run();
  return json({ operationId, path, sha256: actualHash });
}

function parseChanges(changes) {
  if (!Array.isArray(changes) || !changes.length || changes.length > 100) throw new HttpError(400, 'Provide between 1 and 100 file changes.');
  const seen = new Set();
  return changes.map(change => {
    if (!change || typeof change.path !== 'string' || seen.has(change.path)) throw new HttpError(400, 'File changes must use unique paths.');
    seen.add(change.path);
    if (change.content !== null && typeof change.content !== 'string') throw new HttpError(400, 'File content must be text or null.');
    return { path: change.path, content: change.content };
  });
}

function payloadHash(body, changes, images) {
  return digest(JSON.stringify({ baseSha: body.baseSha, message: body.message, move: body.move ?? null,
    changes, images: images.map(({ path, sha256 }) => ({ path, sha256 })).sort((a, b) => a.path.localeCompare(b.path)) }));
}

async function recordAudit(env, actor, operationId, baseSha, commitSha) {
  await env.DB.prepare(`INSERT INTO audit(id, actor, action, subject, details)
    SELECT ?, ?, 'card_catalogue_commit', ?, ? WHERE NOT EXISTS (
      SELECT 1 FROM audit WHERE actor = ? AND action = 'card_catalogue_commit' AND json_extract(details, '$.operationId') = ?
    )`).bind(crypto.randomUUID(), actor, commitSha, JSON.stringify({ operationId, baseSha, commitSha }), actor, operationId).run();
}

async function reconcile(env, actor, operationId, candidateSha) {
  const record = await env.DB.prepare('SELECT status, base_sha FROM card_editor_operations WHERE actor = ? AND operation_id = ?')
    .bind(actor, operationId).first();
  const token = (await createInstallationToken(env)).token;
  let currentSha = await head(token);
  const onBranch = await isCommitOnBranch(token, candidateSha, currentSha);
  if (!onBranch) {
    if (currentSha !== record.base_sha) throw Object.assign(new HttpError(409, 'The card repository changed. Reload and review your edits.'), { currentSha });
    try { currentSha = await advanceCardRef(token, candidateSha); }
    catch (error) {
      const observed = await head(token);
      if (!(await isCommitOnBranch(token, candidateSha, observed))) {
        if (error.status === 422 || error.status === 409) throw Object.assign(new HttpError(409, 'The card repository changed. Reload and review your edits.'), { currentSha: observed });
        throw error;
      }
      currentSha = observed;
    }
  }
  try {
    await recordAudit(env, actor, operationId, record.base_sha, candidateSha);
  } catch {
    await env.DB.prepare(`UPDATE card_editor_operations SET status = 'pending_sync', updated_at = unixepoch()
      WHERE actor = ? AND operation_id = ?`).bind(actor, operationId).run();
    return { operationId, candidateSha, headSha: currentSha, status: 'saved-pending-sync' };
  }
  await env.DB.prepare(`UPDATE card_editor_operations SET status = 'saved', updated_at = unixepoch()
    WHERE actor = ? AND operation_id = ?`).bind(actor, operationId).run();
  try {
    const synced = await syncCatalog(env, { force: true });
    if (synced?.sha !== currentSha) throw new Error('catalogue head has not propagated');
    return { operationId, candidateSha, headSha: currentSha, status: 'saved' };
  } catch {
    await env.DB.prepare(`UPDATE card_editor_operations SET status = 'pending_sync', updated_at = unixepoch()
      WHERE actor = ? AND operation_id = ?`).bind(actor, operationId).run();
    return { operationId, candidateSha, headSha: currentSha, status: 'saved-pending-sync' };
  }
}

async function saveChanges(request, env, { revertIntent = null } = {}) {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST to save card changes.', { Allow: 'POST' });
  if (request.headers.get('Origin') !== env.APP_ORIGIN) throw new HttpError(403, 'Open Atlas to save card changes.');
  const user = await requireUser(request, env, { admin: true, write: true });
  await env.DB.prepare('DELETE FROM card_editor_operations WHERE actor = ? AND expires_at < unixepoch() - 2592000').bind(user.id).run();
  const body = await bodyJson(request, 3 * 1024 * 1024);
  const operationId = body.operationId;
  if (typeof operationId !== 'string' || !operationPattern.test(operationId) || !shaPattern.test(body.baseSha ?? '')) throw new HttpError(400, 'The save operation details are invalid.');
  const changes = parseChanges(body.changes);
  const images = Array.isArray(body.images) ? body.images : [];
  if (images.length > 20) throw new HttpError(400, 'An operation can include at most 20 images.');
  for (const image of images) {
    if (!image || typeof image.path !== 'string' || !hashPattern.test(image.sha256 ?? '')) throw new HttpError(400, 'An image reference is invalid.');
    assertValid(validateCardPath(image.path, []));
    if (changes.some(change => change.path === image.path)) throw new HttpError(400, 'A file cannot be changed twice.');
  }
  const hash = await payloadHash(body, changes, images);
  await env.DB.prepare(`INSERT INTO card_editor_operations(actor, operation_id, base_sha, status, result)
    VALUES (?, ?, ?, 'uploading', '{"kind":"editor"}') ON CONFLICT(actor, operation_id) DO NOTHING`).bind(user.id, operationId, body.baseSha).run();
  const op = await env.DB.prepare('SELECT * FROM card_editor_operations WHERE actor = ? AND operation_id = ?').bind(user.id, operationId).first();
  if (!op || op.expires_at <= Date.now() / 1000 || op.base_sha !== body.baseSha) throw new HttpError(409, 'The image upload operation expired. Start a new save.');
  if (op.result !== (revertIntent ?? '{"kind":"editor"}')) throw new HttpError(409, 'This operation ID belongs to a different editor action.');
  if (op.payload_hash && op.payload_hash !== hash) throw new HttpError(409, 'This operation ID was already used for different changes.');
  if (op.candidate_sha) return json(await reconcile(env, user.id, operationId, op.candidate_sha));
  if (op.status !== 'uploading') throw new HttpError(409, 'This save operation cannot be resumed.');

  const uploaded = await env.DB.prepare('SELECT path, sha256, blob_sha FROM card_editor_uploads WHERE actor = ? AND operation_id = ?')
    .bind(user.id, operationId).all();
  const uploadByPath = new Map((uploaded.results ?? []).map(row => [row.path, row]));
  if (images.some(image => uploadByPath.get(image.path)?.sha256 !== image.sha256) || uploadByPath.size !== images.length) {
    throw new HttpError(422, 'The uploaded images do not match this save.');
  }

  const token = (await createInstallationToken(env)).token;
  const currentSha = await head(token);
  if (currentSha !== body.baseSha) throw Object.assign(new HttpError(409, 'The card repository changed. Reload and review your edits.'), { currentSha });
  const metadata = await currentMetadata(token, body.baseSha);
  assertValid(validateCardCatalog(metadata));
  const repositoryPaths = await readCardTreePaths(token, body.baseSha);
  const uploadedPaths = new Set(images.map(image => image.path));
  const metadataChange = changes.find(item => item.path === 'metadata.json');
  let finalMetadata = metadata;
  if (metadataChange) {
    try { finalMetadata = JSON.parse(metadataChange.content); }
    catch { throw new HttpError(422, 'metadata.json must contain valid JSON.'); }
  }
  for (const image of images) {
    assertValid(validateCardPath(image.path, metadata.cards.map(card => card.path)));
    if (!finalMetadata.cards.some(card => card.path === image.path)) throw new HttpError(422, `Uploaded image is not referenced by the catalogue: ${image.path}.`);
  }
  const allChanges = [];
  for (const change of changes) {
    if (change.path === 'metadata.json') {
      let next;
      try { next = JSON.parse(change.content); } catch { throw new HttpError(422, 'metadata.json must contain valid JSON.'); }
      assertValid(validateCardChanges(metadata, { 'metadata.json': JSON.stringify(next) }));
      assertValid(validateCardCatalog(next));
      buildCardCatalog(next, path => pinnedCardUrl(body.baseSha, path));
      catalogFrom(buildCardCatalog(next, path => pinnedCardUrl(body.baseSha, path)));
      for (const card of next.cards) {
        if (!repositoryPaths.has(card.path) && !uploadedPaths.has(card.path)) throw new HttpError(422, `Card art is missing: ${card.path}.`);
      }
      allChanges.push({ path: change.path, content: change.content });
    } else {
      assertValid(validateCardPath(change.path, metadata.cards.map(card => card.path)));
      if (change.content === null) {
        const existing = await readCardFile(token, change.path, body.baseSha).catch(error => {
          if (error.status === 404) return null;
          throw error;
        });
        if (!existing) throw new HttpError(422, 'The image selected for removal does not exist.');
        allChanges.push({ path: change.path, content: null });
      } else {
        throw new HttpError(422, 'Upload card art through the validated image endpoint.');
      }
    }
  }
  const removedPaths = new Set(changes.filter(item => item.content === null).map(item => item.path));
  for (const path of removedPaths) {
    if (finalMetadata.cards.some(card => card.path === path)) throw new HttpError(422, 'The catalogue still references an image selected for removal.');
  }
  const { added, retired } = cardPathChanges(metadata, finalMetadata, body.move);
  if (added.length && !revertIntent) {
    const reserved = await env.DB.prepare(`SELECT path FROM retired_card_paths
      WHERE path_key IN (${added.map(() => '?').join(',')}) LIMIT 1`).bind(...added.map(pathKey)).first();
    if (reserved) throw new HttpError(422, `Use a new artwork path. ${reserved.path} belongs to a retired catalogue entry.`);
  }
  for (const card of finalMetadata.cards) {
    if (!repositoryPaths.has(card.path) && !uploadedPaths.has(card.path)) throw new HttpError(422, `Card art is missing: ${card.path}.`);
  }
  if (!changes.some(change => change.path === 'metadata.json') && images.length === 0 && !changes.length) throw new HttpError(400, 'No changes were provided.');
  for (const image of images) allChanges.push({ path: image.path, value: { sha: uploadByPath.get(image.path).blob_sha, mode: '100644', type: 'blob' } });
  const candidate = await prepareCardCommit({ token, baseSha: body.baseSha, changes: allChanges, message: body.message });
  await env.DB.batch([
    env.DB.prepare(`UPDATE card_editor_operations SET payload_hash = ?, candidate_sha = ?, status = 'candidate', updated_at = unixepoch()
      WHERE actor = ? AND operation_id = ? AND candidate_sha IS NULL AND (payload_hash IS NULL OR payload_hash = ?)`)
      .bind(hash, candidate.commitSha, user.id, operationId, hash),
    ...retired.map(({ path, movedTo }) => env.DB.prepare(`INSERT OR IGNORE INTO retired_card_paths(path_key, path, moved_to, candidate_sha)
      SELECT ?, ?, ?, ? FROM card_editor_operations WHERE actor = ? AND operation_id = ? AND candidate_sha = ?`)
      .bind(pathKey(path), path, movedTo, candidate.commitSha, user.id, operationId, candidate.commitSha)),
  ]);
  const persisted = await env.DB.prepare('SELECT payload_hash, candidate_sha FROM card_editor_operations WHERE actor = ? AND operation_id = ?')
    .bind(user.id, operationId).first();
  if (persisted?.payload_hash !== hash || !persisted.candidate_sha) throw new HttpError(409, 'This operation ID was already used for different changes.');
  const committed = await reconcile(env, user.id, operationId, persisted.candidate_sha);
  return json(committed);
}

async function revertPlan(token, baseSha, sourceSha, path) {
  if (!shaPattern.test(baseSha ?? '') || !shaPattern.test(sourceSha ?? '') || validateCardPath(path, []).length) {
    throw new HttpError(400, 'Choose a valid catalogue revision and card path.');
  }
  const currentSha = await head(token);
  if (currentSha !== baseSha) throw Object.assign(new HttpError(409, 'The card repository changed. Reload before previewing a revert.'), { currentSha });
  if (!(await isCommitOnBranch(token, sourceSha, baseSha))) throw new HttpError(422, 'The selected source revision is not an ancestor of the current catalogue.');
  const [currentMetadata, sourceMetadata] = await Promise.all([
    currentMetadataAt(token, baseSha), currentMetadataAt(token, sourceSha),
  ]);
  assertValid(validateCardCatalog(currentMetadata));
  assertValid(validateCardCatalog(sourceMetadata));
  const currentCard = currentMetadata.cards.find(card => card.path === path) ?? null;
  const restoreCard = sourceMetadata.cards.find(card => card.path === path) ?? null;
  const nextMetadata = restoreCardMetadata(currentMetadata, sourceMetadata, path);

  const [currentFile, sourceFile] = await Promise.all([
    readCardFile(token, path, baseSha).catch(error => error.status === 404 ? null : Promise.reject(error)),
    readCardFile(token, path, sourceSha).catch(error => error.status === 404 ? null : Promise.reject(error)),
  ]);
  if (restoreCard && !sourceFile) throw new HttpError(422, 'The selected source revision has no artwork for this card.');
  const changes = [];
  if (JSON.stringify(nextMetadata) !== JSON.stringify(currentMetadata)) {
    assertValid(validateCardCatalog(nextMetadata));
    const repoPaths = await readCardTreePaths(token, baseSha);
    const sourcePaths = new Set(nextMetadata.cards.map(card => card.path));
    for (const cardPath of sourcePaths) {
      if (!repoPaths.has(cardPath) && !(cardPath === path && sourceFile)) throw new HttpError(422, `Card art is missing: ${cardPath}.`);
    }
    buildCardCatalog(nextMetadata, imagePath => pinnedCardUrl(baseSha, imagePath));
    catalogFrom(buildCardCatalog(nextMetadata, imagePath => pinnedCardUrl(baseSha, imagePath)));
    changes.push({ path: 'metadata.json', content: JSON.stringify(nextMetadata, null, 2) });
  }
  const imageChanged = sourceFile?.sha !== currentFile?.sha;
  if (imageChanged && sourceFile) {
    const bytes = decodeGitFile(sourceFile);
    inspectPng(bytes);
  }
  if (imageChanged && !sourceFile && currentFile) changes.push({ path, content: null });
  return {
    baseSha, sourceSha, path, currentCard, restoreCard,
    changed: {
      fields: [...new Set([...Object.keys(currentCard ?? {}), ...Object.keys(restoreCard ?? {})])]
        .filter(field => JSON.stringify(currentCard?.[field]) !== JSON.stringify(restoreCard?.[field])),
      artwork: imageChanged,
    },
    canRevert: changes.length > 0 || imageChanged,
    reason: changes.length === 0 && !imageChanged ? 'This card already matches that revision.' : null,
    changes, imageChanged: imageChanged && Boolean(sourceFile),
    imageSha: sourceFile?.sha ?? null,
  };
}

export function restoreCardMetadata(current, source, path) {
  if (!current || !Array.isArray(current.cards) || !source || !Array.isArray(source.cards) || typeof path !== 'string') {
    throw new TypeError('Expected catalogue metadata and a card path.');
  }
  const next = { ...current, cards: [...current.cards] };
  const historical = source.cards.find(card => card?.path === path);
  const index = next.cards.findIndex(card => card?.path === path);
  if (historical) {
    if (index >= 0) next.cards[index] = { ...historical };
    else {
      const historicalIndex = source.cards.findIndex(card => card?.path === path);
      next.cards.splice(Math.min(historicalIndex, next.cards.length), 0, { ...historical });
    }
  } else if (index >= 0) next.cards.splice(index, 1);
  return next;
}

async function currentMetadataAt(token, sha) {
  const metadata = await currentMetadata(token, sha);
  return metadata;
}

async function revertPreview(request, env, url) {
  if (request.method !== 'GET') throw new HttpError(405, 'Use GET to preview a revert.', { Allow: 'GET' });
  await requireUser(request, env, { admin: true });
  const token = (await createInstallationToken(env)).token;
  const plan = await revertPlan(token, url.searchParams.get('baseSha'), url.searchParams.get('sourceSha'), url.searchParams.get('path'));
  const { changes, imageChanged, imageSha, ...preview } = plan;
  return json(preview);
}

async function revertCard(request, env) {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST to revert a card.', { Allow: 'POST' });
  if (request.headers.get('Origin') !== env.APP_ORIGIN) throw new HttpError(403, 'Open Atlas to revert card changes.');
  const user = await requireUser(request, env, { admin: true, write: true });
  const body = await bodyJson(request, 20000);
  if (typeof body.operationId !== 'string' || !operationPattern.test(body.operationId)) throw new HttpError(400, 'The revert operation ID is invalid.');
  if (!shaPattern.test(body.baseSha ?? '') || !shaPattern.test(body.sourceSha ?? '') || typeof body.path !== 'string') {
    throw new HttpError(400, 'Choose a valid catalogue revision and card path.');
  }
  const intent = JSON.stringify({ kind: 'revert', baseSha: body.baseSha, sourceSha: body.sourceSha, path: body.path });
  const priorOperation = await env.DB.prepare('SELECT * FROM card_editor_operations WHERE actor = ? AND operation_id = ?')
    .bind(user.id, body.operationId).first();
  if (!priorOperation) {
    await env.DB.prepare(`INSERT INTO card_editor_operations(actor, operation_id, base_sha, status, result)
      VALUES (?, ?, ?, 'uploading', ?) ON CONFLICT(actor, operation_id) DO NOTHING`)
      .bind(user.id, body.operationId, body.baseSha, intent).run();
  }
  const operation = await env.DB.prepare('SELECT * FROM card_editor_operations WHERE actor = ? AND operation_id = ?')
    .bind(user.id, body.operationId).first();
  if (!operation || operation.base_sha !== body.baseSha || operation.expires_at <= Date.now() / 1000 || operation.result !== intent) {
    throw new HttpError(409, 'This operation ID belongs to a different or expired editor action.');
  }
  if (operation.candidate_sha) return json(await reconcile(env, user.id, body.operationId, operation.candidate_sha));
  if (operation.status !== 'uploading') throw new HttpError(409, 'This revert operation cannot be resumed. Start a new revert.');
  const token = (await createInstallationToken(env)).token;
  const plan = await revertPlan(token, body.baseSha, body.sourceSha, body.path);
  if (!plan.canRevert) throw new HttpError(409, plan.reason);

  const imageRefs = [];
  if (plan.imageChanged) {
    const sourceFile = await readCardFile(token, body.path, body.sourceSha);
    const bytes = decodeGitFile(sourceFile);
    inspectPng(bytes);
    const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
    let upload = await env.DB.prepare('SELECT sha256, blob_sha FROM card_editor_uploads WHERE actor = ? AND operation_id = ? AND path = ?')
      .bind(user.id, body.operationId, body.path).first();
    if (upload?.sha256 !== sha256) {
      const blobSha = await createCardBlob(token, bytes);
      await env.DB.prepare(`INSERT INTO card_editor_uploads(actor, operation_id, path, sha256, blob_sha)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(actor, operation_id, path) DO UPDATE SET
        sha256 = excluded.sha256, blob_sha = excluded.blob_sha, created_at = unixepoch()`)
        .bind(user.id, body.operationId, body.path, sha256, blobSha).run();
      upload = { sha256, blob_sha: blobSha };
    }
    imageRefs.push({ path: body.path, sha256 });
  }
  const message = typeof body.message === 'string' ? body.message : `Restore ${plan.restoreCard?.name ?? 'card'} from ${body.sourceSha.slice(0, 7)}`;
  const payload = { operationId: body.operationId, baseSha: body.baseSha, message, changes: plan.changes, images: imageRefs };
  const headers = new Headers(request.headers);
  headers.set('Content-Type', 'application/json');
  return saveChanges(new Request(request.url, { method: 'POST', headers, body: JSON.stringify(payload) }), env, { revertIntent: intent });
}

export async function cardEditorRoute(request, env, url) {
  try {
    if (url.pathname === '/api/admin/cards') return await getEditor(request, env);
    if (url.pathname === '/api/admin/cards/image') return await uploadImage(request, env);
    if (url.pathname === '/api/admin/cards/commit') return await saveChanges(request, env);
    if (url.pathname === '/api/admin/cards/revert-preview') return await revertPreview(request, env, url);
    if (url.pathname === '/api/admin/cards/revert') return await revertCard(request, env);
    return null;
  } catch (error) {
    if (error instanceof HttpError && error.currentSha) {
      return json({ error: error.message, currentSha: error.currentSha }, error.status, error.headers);
    }
    throw error;
  }
}
