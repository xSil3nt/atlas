import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { authRoute, digest, safeReturn } from '../worker/auth.js';
import { accountsRoute } from '../worker/accounts.js';

const origin = 'https://atlas.shazin.dev';

function fixture() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(readFileSync(new URL('../migrations/0002_accounts.sql', import.meta.url), 'utf8'));
  function prepare(query, values = []) {
    return {
      bind: (...args) => prepare(query, args),
      first: async () => sql.prepare(query).get(...values) ?? null,
      run: async () => ({ meta: sql.prepare(query).run(...values) }),
    };
  }
  const DB = { prepare, batch: statements => Promise.all(statements.map(statement => statement.run())) };
  return { sql, env: { DB, APP_ORIGIN: origin, DISCORD_CLIENT_ID: 'fixture', DISCORD_CLIENT_SECRET: 'fixture' } };
}

async function authenticate(env) {
  const start = new URL('/api/auth/discord?return=%2Fpacks%3Fmode%3Dpack%23packs', origin);
  const response = await authRoute(new Request(start), env, start);
  const params = new URL(response.headers.get('Location')).searchParams;
  assert.equal(params.get('scope'), 'identify');
  assert.equal(params.get('redirect_uri'), origin + '/api/auth/discord/callback');
  const nonce = response.headers.get('Set-Cookie').split(';')[0];
  const callback = new URL('/api/auth/discord/callback', origin);
  callback.search = new URLSearchParams({ state: params.get('state'), code: 'fixture' });
  const request = new Request(callback, { headers: { Cookie: nonce } });
  const provider = async url => url.endsWith('/token')
    ? Response.json({ access_token: 'fixture' })
    : Response.json({ id: '111111111111111111', username: 'Atlas player' });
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
  const url = new URL('/api/me', origin);
  const request = new Request(url, { headers: { Cookie: cookie } });
  const signedIn = await (await authRoute(request, env, url)).json();
  assert.equal(signedIn.user.role, 'user');
  assert.match(signedIn.csrf, /^[a-f0-9]{64}$/);
  const stored = sql.prepare('SELECT token_hash FROM sessions').get();
  assert.equal(stored.token_hash, await digest(cookie.split('=')[1]));
  const admin = new URL('/api/admin/accounts', origin);
  await assert.rejects(accountsRoute(new Request(admin, { headers: { Cookie: cookie } }), env, admin), { status: 403 });
  const logout = new URL('/api/logout', origin);
  await assert.rejects(authRoute(new Request(logout, {
    method: 'POST', headers: { Cookie: cookie, Origin: 'https://example.com', 'X-Atlas-CSRF': signedIn.csrf },
  }), env, logout), { status: 403 });
  sql.exec("UPDATE users SET status = 'suspended'");
  assert.deepEqual(await (await authRoute(request, env, url)).json(), { user: null });
});

test('the database guards the last active admin and OAuth return paths stay local', () => {
  const { sql } = fixture();
  sql.exec("INSERT INTO users(id, discord_id, display_name, role) VALUES ('a', '1', 'Admin', 'admin')");
  assert.throws(() => sql.exec("UPDATE users SET role = 'user' WHERE id = 'a'"), /Atlas needs an active admin/);
  assert.throws(() => sql.exec("UPDATE users SET status = 'suspended' WHERE id = 'a'"), /Atlas needs an active admin/);
  for (const path of ['//example.com', '/\\example.com', '/api/logout', 'https://example.com']) {
    assert.equal(safeReturn(path, origin), '/');
  }
  assert.equal(safeReturn('/packs?mode=pack#packs', origin), '/packs?mode=pack#packs');
});
