import { bodyJson, publicProfile, randomToken, requireUser } from './auth.js';
import { HttpError, json } from './http.js';
import { validateThemePreference } from '../shared/themes.js';

export async function accountsRoute(request, env, url) {
  const path = url.pathname;
  if (path === '/api/account' && request.method === 'PATCH') {
    const user = await requireUser(request, env, { write: true });
    const body = await bodyJson(request);
    const hasName = Object.hasOwn(body, 'name');
    const hasTheme = Object.hasOwn(body, 'theme');
    if (!hasName && !hasTheme) throw new HttpError(400, 'Provide a profile change to save.');
    const sets = [];
    const params = [];
    if (hasName) {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > 80) throw new HttpError(400, 'Enter a name of up to 80 characters.');
      sets.push('display_name = ?');
      params.push(name);
    }
    if (hasTheme) {
      const check = validateThemePreference(body.theme);
      if (!check.ok) throw new HttpError(400, check.error);
      sets.push('theme = ?');
      params.push(check.value ? JSON.stringify(check.value) : null);
    }
    params.push(user.id);
    const result = await env.DB.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ? AND status = 'active'
      RETURNING id, display_name, avatar, role, theme`)
      .bind(...params).first();
    if (!result) throw new HttpError(401, 'Sign in again.');
    return json({ user: publicProfile(result) });
  }
  if (path === '/api/account/export' && request.method === 'GET') {
    const user = await requireUser(request, env);
    const [created, decks, entries] = await env.DB.batch([
      env.DB.prepare('SELECT created_at FROM users WHERE id = ?').bind(user.id),
      env.DB.prepare(`SELECT name, mode, revision, contents, casual_pool, catalog_sha FROM decks
        WHERE owner = ? ORDER BY updated_at DESC LIMIT 100`).bind(user.id),
      env.DB.prepare(`SELECT events.id, events.title, events.mode, event_players.seed,
        event_players.joined_at, event_players.deck, event_players.deck_submitted_at
        FROM event_players JOIN events ON events.id = event_players.event_id
        WHERE event_players.user_id = ? ORDER BY event_players.joined_at DESC LIMIT 100`).bind(user.id),
    ]);
    return json({ profile: publicProfile(user), createdAt: created.results[0].created_at,
      decks: decks.results.map(deck => ({ ...deck, contents: JSON.parse(deck.contents), casual_pool: JSON.parse(deck.casual_pool) })),
      events: entries.results.map(entry => ({ ...entry, deck: entry.deck ? JSON.parse(entry.deck) : null })) });
  }
  if (path === '/api/account' && request.method === 'DELETE') {
    const user = await requireUser(request, env, { write: true });
    const body = await bodyJson(request);
    if (body.confirm !== 'delete') throw new HttpError(400, 'Confirm account deletion.');
    try {
      await env.DB.batch([
        env.DB.prepare(`UPDATE users SET discord_id = NULL, display_name = 'Deleted player', avatar = NULL,
          theme = NULL, role = 'user', status = 'deleted' WHERE id = ? AND status = 'active'`).bind(user.id),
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
    const users = await env.DB.prepare(`SELECT id, discord_id, display_name, avatar, role, created_at FROM users
      WHERE id > ? AND status = 'active' ORDER BY id LIMIT 50`).bind(cursor).all();
    return json({ users: users.results, after: users.results.length === 50 ? users.results.at(-1).id : null });
  }
  const match = /^\/api\/admin\/accounts\/([a-f0-9]{64})$/.exec(path);
  if (match && request.method === 'PATCH') {
    const admin = await requireUser(request, env, { admin: true, write: true });
    const { role, name } = await bodyJson(request);
    if (!['user', 'admin'].includes(role)) {
      throw new HttpError(400, 'Choose a role.');
    }
    if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.trim().length > 80)) {
      throw new HttpError(400, 'Enter a name of up to 80 characters.');
    }
    const displayName = name === undefined ? null : name.trim();
    const target = match[1];
    const operation = randomToken();
    try {
      const results = await env.DB.batch([
        env.DB.prepare(`INSERT INTO audit(id, actor, action, subject, details)
          SELECT ?, ?, 'account access', target.id,
            json_object('previousRole', target.role, 'role', ?, 'previousName', target.display_name,
              'name', coalesce(?, target.display_name))
          FROM users target JOIN users actor ON actor.id = ?
          WHERE target.id = ? AND target.status = 'active' AND actor.role = 'admin' AND actor.status = 'active'`)
          .bind(operation, admin.id, role, displayName, admin.id, target),
        env.DB.prepare(`UPDATE users SET role = ?, display_name = coalesce(?, display_name)
          WHERE id = ? AND status = 'active' AND EXISTS (SELECT 1 FROM audit WHERE id = ?)`).bind(role, displayName, target, operation),
      ]);
      if (results[1].meta.changes !== 1) throw new HttpError(404, 'Account unavailable.');
      return json({ id: target, role });
    } catch (error) {
      if (error.message.includes('Atlas needs an active admin')) throw new HttpError(409, 'Atlas needs an active admin.');
      throw error;
    }
  }
  if (match && request.method === 'DELETE') {
    const admin = await requireUser(request, env, { admin: true, write: true });
    const body = await bodyJson(request);
    if (body.confirm !== 'delete') throw new HttpError(400, 'Confirm account deletion.');
    const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'Deleted by admin';
    if (reason.length > 300) throw new HttpError(400, 'Reason must be 300 characters or fewer.');
    const target = match[1];
    const operation = randomToken();
    try {
      const results = await env.DB.batch([
        env.DB.prepare(`INSERT INTO audit(id, actor, action, subject, details)
          SELECT ?, ?, 'account delete', target.id,
            json_object('previousRole', target.role, 'reason', ?)
          FROM users target JOIN users actor ON actor.id = ?
          WHERE target.id = ? AND target.status = 'active' AND actor.role = 'admin' AND actor.status = 'active'`)
          .bind(operation, admin.id, reason, admin.id, target),
        env.DB.prepare(`UPDATE users SET discord_id = NULL, display_name = 'Deleted player', avatar = NULL,
          theme = NULL, role = 'user', status = 'deleted'
          WHERE id = ? AND status = 'active' AND EXISTS (SELECT 1 FROM audit WHERE id = ?)`).bind(target, operation),
        env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?
          AND EXISTS (SELECT 1 FROM audit WHERE id = ?)`).bind(target, operation),
      ]);
      if (results[1].meta.changes !== 1) throw new HttpError(404, 'Account unavailable.');
      return json({ id: target, deleted: true });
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
