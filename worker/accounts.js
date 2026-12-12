import { bodyJson, publicProfile, randomToken, requireUser } from './auth.js';
import { HttpError, json } from './http.js';

export async function accountsRoute(request, env, url) {
  const path = url.pathname;
  if (path === '/api/account' && request.method === 'PATCH') {
    const user = await requireUser(request, env, { write: true });
    const body = await bodyJson(request);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 80) throw new HttpError(400, 'Enter a name of up to 80 characters.');
    const avatar = body.avatar;
    if (avatar !== undefined && avatar !== null && !['heart', 'blood', 'eye', 'brain', 'soul'].includes(avatar)) {
      throw new HttpError(400, 'Choose an Atlas avatar.');
    }
    const result = await env.DB.prepare(`UPDATE users SET display_name = ?,
      avatar = CASE WHEN ? THEN ? ELSE avatar END WHERE id = ? AND status = 'active'
      RETURNING id, display_name, avatar, role`)
      .bind(name, avatar !== undefined ? 1 : 0, avatar ? `/tokens/${avatar}.png` : null, user.id).first();
    if (!result) throw new HttpError(401, 'Sign in again.');
    return json({ user: publicProfile(result) });
  }
  if (path === '/api/account/export' && request.method === 'GET') {
    const user = await requireUser(request, env);
    const [created, decks, entries] = await env.DB.batch([
      env.DB.prepare('SELECT created_at FROM users WHERE id = ?').bind(user.id),
      env.DB.prepare(`SELECT name, mode, revision, contents, casual_pool, catalog_sha FROM decks
        WHERE owner = ? ORDER BY updated_at DESC LIMIT 100`).bind(user.id),
      env.DB.prepare(`SELECT events.id, entrants.status, entrants.joined_at, submissions.revision,
        submissions.lists, submissions.digest FROM entrants JOIN events ON events.id = entrants.event_id
        LEFT JOIN submissions ON submissions.event_id = events.id AND submissions.user_id = entrants.user_id
        WHERE entrants.user_id = ? ORDER BY entrants.joined_at DESC LIMIT 100`).bind(user.id),
    ]);
    return json({ profile: publicProfile(user), createdAt: created.results[0].created_at,
      decks: decks.results.map(deck => ({ ...deck, contents: JSON.parse(deck.contents), casual_pool: JSON.parse(deck.casual_pool) })),
      events: entries.results.map(entry => ({ ...entry, lists: JSON.parse(entry.lists) })) });
  }
  if (path === '/api/account' && request.method === 'DELETE') {
    const user = await requireUser(request, env, { write: true });
    const body = await bodyJson(request);
    if (body.confirm !== 'delete') throw new HttpError(400, 'Confirm account deletion.');
    try {
      await env.DB.batch([
        env.DB.prepare(`UPDATE users SET discord_id = NULL, display_name = 'Deleted player', avatar = NULL,
          role = 'user', status = 'deleted' WHERE id = ? AND status = 'active'`).bind(user.id),
        env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
      ]);
      return json({ user: null });
    } catch (error) {
      if (error.message.includes('Atlas needs an active admin')) throw new HttpError(409, 'Atlas needs an active admin.');
      throw error;
    }
  }
  if (path === '/api/admin/accounts' && request.method === 'GET') {
    await requireUser(request, env, { admin: true });
    const cursor = url.searchParams.get('after') || '';
    const users = await env.DB.prepare(`SELECT id, display_name, role, status FROM users
      WHERE id > ? AND status <> 'deleted' ORDER BY id LIMIT 50`).bind(cursor).all();
    return json({ users: users.results, after: users.results.length === 50 ? users.results.at(-1).id : null });
  }
  const match = /^\/api\/admin\/accounts\/([a-f0-9]{64})$/.exec(path);
  if (match && request.method === 'PATCH') {
    const admin = await requireUser(request, env, { admin: true, write: true });
    const { role, status, reason } = await bodyJson(request);
    if (!['user', 'admin'].includes(role) || !['active', 'suspended'].includes(status)
        || typeof reason !== 'string' || !reason.trim() || reason.length > 300) {
      throw new HttpError(400, 'Choose a role and status and enter a reason.');
    }
    const target = match[1];
    const operation = randomToken();
    try {
      const results = await env.DB.batch([
        env.DB.prepare(`INSERT INTO audit(id, actor, action, subject, details)
          SELECT ?, ?, 'account access', target.id,
            json_object('previousRole', target.role, 'previousStatus', target.status, 'role', ?, 'status', ?, 'reason', ?)
          FROM users target JOIN users actor ON actor.id = ?
          WHERE target.id = ? AND target.status <> 'deleted' AND actor.role = 'admin' AND actor.status = 'active'`)
          .bind(operation, admin.id, role, status, reason.trim(), admin.id, target),
        env.DB.prepare(`UPDATE users SET role = ?, status = ?
          WHERE id = ? AND EXISTS (SELECT 1 FROM audit WHERE id = ?)`).bind(role, status, target, operation),
        env.DB.prepare(`DELETE FROM sessions WHERE user_id = ? AND ?
          AND EXISTS (SELECT 1 FROM audit WHERE id = ?)`).bind(target, status === 'suspended' ? 1 : 0, operation),
      ]);
      if (results[1].meta.changes !== 1) throw new HttpError(404, 'Account unavailable.');
      return json({ id: target, role, status });
    } catch (error) {
      if (error.message.includes('Atlas needs an active admin')) throw new HttpError(409, 'Atlas needs an active admin.');
      throw error;
    }
  }
  if (path === '/api/admin/account-audit' && request.method === 'GET') {
    await requireUser(request, env, { admin: true });
    const subject = url.searchParams.get('account');
    const entries = await env.DB.prepare(`SELECT actor, details, created_at FROM audit
      WHERE subject = ? AND action = 'account access' ORDER BY created_at DESC LIMIT 50`).bind(subject).all();
    return json({ entries: entries.results.map(row => ({ ...row, details: JSON.parse(row.details) })) });
  }
}
