import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ORIGIN, callRoute, seedAccount } from './api-helper.js';
import { createMemoryD1 } from './d1-helper.js';
import { authRoute, digest, safeReturn } from '../worker/auth.js';
import { accountsRoute } from '../worker/accounts.js';

function fixture() {
  const { sql, DB } = createMemoryD1(['0002_accounts.sql', '0011_user_themes.sql']);
  return { sql, env: { DB, APP_ORIGIN: ORIGIN, DISCORD_CLIENT_ID: 'fixture', DISCORD_CLIENT_SECRET: 'fixture' } };
}

async function authenticate(env) {
  const start = new URL('/api/auth/discord?return=%2Fpacks%3Fmode%3Dpack%23packs', ORIGIN);
  const response = await authRoute(new Request(start), env, start);
  const params = new URL(response.headers.get('Location')).searchParams;
  assert.equal(params.get('scope'), 'identify');
  assert.equal(params.get('redirect_uri'), ORIGIN + '/api/auth/discord/callback');
  const nonce = response.headers.get('Set-Cookie').split(';')[0];
  const callback = new URL('/api/auth/discord/callback', ORIGIN);
  callback.search = new URLSearchParams({ state: params.get('state'), code: 'fixture' });
  const request = new Request(callback, { headers: { Cookie: nonce } });
  const provider = async (url, options) => {
    assert.match(options.headers['User-Agent'], /^DiscordBot \(/);
    assert.equal(options.redirect, 'manual');
    if (url === 'https://discord.com/api/v10/oauth2/token') {
      assert.equal(options.headers['Content-Type'], 'application/x-www-form-urlencoded');
      assert.equal(options.body.get('redirect_uri'), ORIGIN + '/api/auth/discord/callback');
      return Response.json({ access_token: 'fixture' });
    }
    assert.equal(url, 'https://discord.com/api/v10/users/@me');
    assert.equal(options.headers.Authorization, 'Bearer fixture');
    return Response.json({ id: '111111111111111111', username: 'Atlas player' });
  };
  const result = await authRoute(request, env, callback, provider);
  assert.equal(result.headers.get('Location'), '/packs?mode=pack#packs');
  const session = result.headers.getSetCookie().find(value => value.startsWith('__Host-atlas-session='));
  assert.match(session, /HttpOnly; SameSite=Lax; Secure/);
  assert.equal((await authRoute(request, env, callback, provider)).headers.get('Location'), '/?signin=expired');
  return session.split(';')[0];
}

test('Discord state is single use and session permission follows current account status', async () => {
  const { sql, env } = fixture();
  const cookie = await authenticate(env);
  const url = new URL('/api/me', ORIGIN);
  const request = new Request(url, { headers: { Cookie: cookie } });
  const signedIn = await (await authRoute(request, env, url)).json();
  assert.equal(signedIn.user.role, 'user');
  assert.match(signedIn.csrf, /^[a-f0-9]{64}$/);
  const stored = sql.prepare('SELECT token_hash FROM sessions').get();
  assert.equal(stored.token_hash, await digest(cookie.split('=')[1]));
  const admin = new URL('/api/admin/accounts', ORIGIN);
  await assert.rejects(accountsRoute(new Request(admin, { headers: { Cookie: cookie } }), env, admin), { status: 403 });
  const logout = new URL('/api/logout', ORIGIN);
  await assert.rejects(authRoute(new Request(logout, {
    method: 'POST', headers: { Cookie: cookie, Origin: 'https://example.com', 'X-Atlas-CSRF': signedIn.csrf },
  }), env, logout), { status: 403 });
  sql.exec("UPDATE users SET status = 'deleted'");
  assert.deepEqual(await (await authRoute(request, env, url)).json(), { user: null });
});

test('the database guards the last active admin and OAuth return paths stay local', () => {
  const { sql } = fixture();
  sql.exec("INSERT INTO users(id, discord_id, display_name, role) VALUES ('a', '1', 'Admin', 'admin')");
  assert.throws(() => sql.exec("UPDATE users SET role = 'user' WHERE id = 'a'"), /Atlas needs an active admin/);
  assert.throws(() => sql.exec("UPDATE users SET status = 'deleted' WHERE id = 'a'"), /Atlas needs an active admin/);
  for (const path of ['//example.com', '/\\example.com', '/api/logout', 'https://example.com']) {
    assert.equal(safeReturn(path, ORIGIN), '/');
  }
  assert.equal(safeReturn('/packs?mode=pack#packs', ORIGIN), '/packs?mode=pack#packs');
});

test('admin can change account roles without status and cannot demote the last admin', async () => {
  const { sql, env } = fixture();
  const admin = await seedAccount(sql, { id: 'a'.repeat(64), discordId: '100000000000000001', name: 'Host', role: 'admin', tokenChar: '1' });
  const target = await seedAccount(sql, { id: 'b'.repeat(64), discordId: '200000000000000002', name: 'Player', role: 'user', tokenChar: '2' });

  const promote = await callRoute(accountsRoute, env, `/api/admin/accounts/${target.id}`, {
    method: 'PATCH', auth: admin, body: { role: 'admin', reason: 'Promote co-host' },
  });
  assert.equal(promote.status, 200);
  assert.deepEqual(await promote.json(), { id: target.id, role: 'admin' });

  const demote = await callRoute(accountsRoute, env, `/api/admin/accounts/${target.id}`, {
    method: 'PATCH', auth: admin, body: { role: 'user', reason: 'Return to player' },
  });
  assert.equal(demote.status, 200);
  assert.deepEqual(await demote.json(), { id: target.id, role: 'user' });

  const auditRes = await callRoute(accountsRoute, env, `/api/admin/account-audit?account=${target.id}`, { auth: admin });
  assert.equal(auditRes.status, 200);
  const { entries } = await auditRes.json();
  assert.equal(entries.length, 2);
  for (const entry of entries) {
    assert.equal('status' in entry.details, false);
    assert.equal('previousStatus' in entry.details, false);
  }

  const lastAdmin = await callRoute(accountsRoute, env, `/api/admin/accounts/${admin.id}`, {
    method: 'PATCH', auth: admin, body: { role: 'user', reason: 'Remove only admin' },
  });
  assert.equal(lastAdmin.status, 409);
  assert.equal(sql.prepare('SELECT role FROM users WHERE id = ?').get(admin.id).role, 'admin');
  assert.equal(sql.prepare('SELECT count(*) AS n FROM audit WHERE subject = ?').get(admin.id).n, 0);
});

test('admin can delete another active account and cannot delete the last admin', async () => {
  const { sql, env } = fixture();
  const admin = await seedAccount(sql, { id: 'a'.repeat(64), discordId: '100000000000000001', name: 'Host', role: 'admin', tokenChar: '1' });
  const target = await seedAccount(sql, { id: 'b'.repeat(64), discordId: '200000000000000002', name: 'Player', role: 'user', avatar: '/tokens/heart.png', tokenChar: '2' });

  const missingConfirm = await callRoute(accountsRoute, env, `/api/admin/accounts/${target.id}`, {
    method: 'DELETE', auth: admin, body: {},
  });
  assert.equal(missingConfirm.status, 400);

  const deleted = await callRoute(accountsRoute, env, `/api/admin/accounts/${target.id}`, {
    method: 'DELETE', auth: admin, body: { confirm: 'delete', reason: 'Cleanup' },
  });
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), { id: target.id, deleted: true });

  const targetRow = sql.prepare('SELECT discord_id, display_name, avatar, role, status FROM users WHERE id = ?').get(target.id);
  assert.deepEqual({ ...targetRow }, {
    discord_id: null,
    display_name: 'Deleted player',
    avatar: null,
    role: 'user',
    status: 'deleted',
  });
  assert.equal(sql.prepare('SELECT count(*) AS n FROM sessions WHERE user_id = ?').get(target.id).n, 0);

  const auditRow = sql.prepare("SELECT action, details FROM audit WHERE subject = ? AND action = 'account delete'").get(target.id);
  assert.equal(auditRow.action, 'account delete');
  const details = JSON.parse(auditRow.details);
  assert.deepEqual(details, { previousRole: 'user', reason: 'Cleanup' });
  assert.equal('displayName' in details, false);

  const list = await (await callRoute(accountsRoute, env, '/api/admin/accounts', { auth: admin })).json();
  assert.deepEqual(list.users.map(user => user.id), [admin.id]);

  const repeat = await callRoute(accountsRoute, env, `/api/admin/accounts/${target.id}`, {
    method: 'DELETE', auth: admin, body: { confirm: 'delete' },
  });
  assert.equal(repeat.status, 404);

  const lastAdminDelete = await callRoute(accountsRoute, env, `/api/admin/accounts/${admin.id}`, {
    method: 'DELETE', auth: admin, body: { confirm: 'delete', reason: 'Self lock' },
  });
  assert.equal(lastAdminDelete.status, 409);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM audit WHERE subject = ? AND action = 'account delete'").get(admin.id).n, 0);
  assert.equal(sql.prepare('SELECT status FROM users WHERE id = ?').get(admin.id).status, 'active');
});

test('self deletion erases player account while guarding the last active admin', async () => {
  const { sql, env } = fixture();
  const admin = await seedAccount(sql, { id: 'a'.repeat(64), discordId: '100000000000000001', name: 'Host', role: 'admin', tokenChar: '1' });
  const player = await seedAccount(sql, { id: 'b'.repeat(64), discordId: '200000000000000002', name: 'Player', role: 'user', tokenChar: '2' });

  const selfDeleted = await callRoute(accountsRoute, env, '/api/account', {
    method: 'DELETE', auth: player, body: { confirm: 'delete' },
  });
  assert.equal(selfDeleted.status, 200);
  assert.deepEqual(await selfDeleted.json(), { user: null });
  const playerRow = sql.prepare('SELECT discord_id, display_name, avatar, status FROM users WHERE id = ?').get(player.id);
  assert.deepEqual({ ...playerRow }, { discord_id: null, display_name: 'Deleted player', avatar: null, status: 'deleted' });
  assert.equal(sql.prepare('SELECT count(*) AS n FROM sessions WHERE user_id = ?').get(player.id).n, 0);

  const lastAdminSelf = await callRoute(accountsRoute, env, '/api/account', {
    method: 'DELETE', auth: admin, body: { confirm: 'delete' },
  });
  assert.equal(lastAdminSelf.status, 409);
  assert.deepEqual({ ...sql.prepare('SELECT role, status FROM users WHERE id = ?').get(admin.id) }, { role: 'admin', status: 'active' });
});

test('account theme preference saves presets and custom palettes, validates input, and clears on delete', async () => {
  const { sql, env } = fixture();
  await seedAccount(sql, { id: 'a'.repeat(64), discordId: '100000000000000001', name: 'Host', role: 'admin', tokenChar: '1' });
  const player = await seedAccount(sql, { id: 'b'.repeat(64), discordId: '200000000000000002', name: 'Player', role: 'user', tokenChar: '2' });

  const presetRes = await callRoute(accountsRoute, env, '/api/account', {
    method: 'PATCH', auth: player, body: { theme: { preset: 'dracula' } },
  });
  assert.equal(presetRes.status, 200);
  const presetUser = (await presetRes.json()).user;
  assert.equal(presetUser.name, 'Player');
  assert.deepEqual(presetUser.theme, { preset: 'dracula' });

  const meRes = await callRoute(authRoute, env, '/api/me', { auth: player });
  assert.equal(meRes.status, 200);
  assert.deepEqual((await meRes.json()).user.theme, { preset: 'dracula' });

  const custom = {
    bg: '#111218',
    surface: '#1a1c26',
    accent: '#FF8800',
    text: '#f5f6fa',
    muted: '#9aa0b4',
    danger: '#f87171',
  };
  const customRes = await callRoute(accountsRoute, env, '/api/account', {
    method: 'PATCH', auth: player, body: { theme: { preset: 'custom', custom } },
  });
  assert.equal(customRes.status, 200);
  assert.deepEqual((await customRes.json()).user.theme, {
    preset: 'custom',
    custom: { ...custom, accent: '#ff8800' },
  });

  const invalidPreset = await callRoute(accountsRoute, env, '/api/account', {
    method: 'PATCH', auth: player, body: { theme: { preset: 'nope' } },
  });
  assert.equal(invalidPreset.status, 400);

  const invalidHex = await callRoute(accountsRoute, env, '/api/account', {
    method: 'PATCH', auth: player, body: { theme: { preset: 'custom', custom: { ...custom, bg: 'not-hex' } } },
  });
  assert.equal(invalidHex.status, 400);

  const emptyPatch = await callRoute(accountsRoute, env, '/api/account', {
    method: 'PATCH', auth: player, body: {},
  });
  assert.equal(emptyPatch.status, 400);

  const deleted = await callRoute(accountsRoute, env, '/api/account', {
    method: 'DELETE', auth: player, body: { confirm: 'delete' },
  });
  assert.equal(deleted.status, 200);
  assert.equal(sql.prepare('SELECT theme FROM users WHERE id = ?').get(player.id).theme, null);

  await seedAccount(sql, { id: 'c'.repeat(64), discordId: '300000000000000003', name: 'ResetMe', role: 'user', tokenChar: '3' });
  const resetUser = await seedAccount(sql, { id: 'd'.repeat(64), discordId: '400000000000000004', name: 'ResetUser', role: 'user', tokenChar: '4' });
  await callRoute(accountsRoute, env, '/api/account', {
    method: 'PATCH', auth: resetUser, body: { theme: { preset: 'nord' } },
  });
  const resetRes = await callRoute(accountsRoute, env, '/api/account', {
    method: 'PATCH', auth: resetUser, body: { theme: { preset: 'atlas' } },
  });
  assert.equal(resetRes.status, 200);
  assert.equal((await resetRes.json()).user.theme, null);
});
