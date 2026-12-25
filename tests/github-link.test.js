import { test } from 'node:test';
import assert from 'node:assert/strict';
import { githubLinkRoute } from '../worker/github-link.js';
import { createMemoryD1 } from './d1-helper.js';
import { ORIGIN, seedAccount, callRoute } from './api-helper.js';

const migrations = ['0002_accounts.sql', '0009_github_links.sql', '0011_user_themes.sql'];
test('admins can link and disconnect a verified GitHub account using a single-use session-bound state', async () => {
  const { sql, DB } = createMemoryD1(migrations);
  const env = { DB, APP_ORIGIN: ORIGIN, GITHUB_OAUTH_CLIENT_ID: 'client', GITHUB_OAUTH_CLIENT_SECRET: 'secret' };
  const admin = await seedAccount(sql, { id: 'a'.repeat(64), discordId: '100000000000000001', name: 'Admin', role: 'admin', tokenChar: '1' });
  const other = await seedAccount(sql, { id: 'b'.repeat(64), discordId: '100000000000000002', name: 'Other', role: 'admin', tokenChar: '2' });
  const start = await callRoute(githubLinkRoute, env, '/api/account/github/connect?return=%2Fpacks', { method: 'POST', auth: admin });
  const authUrl = new URL((await start.json()).url);
  assert.equal(authUrl.origin, 'https://github.com');
  assert.equal(authUrl.searchParams.has('scope'), false);
  const callback = new URL('/api/auth/github/callback', ORIGIN);
  callback.search = new URLSearchParams({ state: authUrl.searchParams.get('state'), code: 'code' });
  let calls = 0;
  const provider = async (url, options) => {
    calls++;
    if (url.includes('access_token')) { assert.equal(JSON.parse(options.body).client_secret, 'secret'); return Response.json({ access_token: 'token' }); }
    assert.equal(options.headers.Authorization, 'Bearer token');
    return Response.json({ id: 12345, login: 'Silent' });
  };
  const wrongSession = await callRoute(githubLinkRoute, env, callback.pathname + callback.search, { auth: other });
  assert.equal(wrongSession.headers.get('Location'), '/?github=expired');
  const request = new Request(callback, { headers: { Cookie: admin.cookie } });
  const completed = await githubLinkRoute(request, env, callback, provider);
  assert.equal(completed.headers.get('Location'), '/packs?github=connected');
  assert.equal(calls, 2);
  assert.deepEqual({ ...sql.prepare('SELECT github_id, login FROM github_links').get() }, { github_id: 12345, login: 'Silent' });
  assert.equal((await githubLinkRoute(request, env, callback, provider)).headers.get('Location'), '/?github=expired');
  assert.equal(calls, 2);
  const current = await callRoute(githubLinkRoute, env, '/api/account/github', { auth: admin });
  assert.deepEqual(await current.json(), { login: 'Silent', available: true });
  const disconnected = await callRoute(githubLinkRoute, env, '/api/account/github', { method: 'DELETE', auth: admin });
  assert.equal(disconnected.status, 200);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM github_links').get().n, 0);
});
