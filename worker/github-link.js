import { digest, randomToken, requireUser, safeReturn } from './auth.js';
import { HttpError, json } from './http.js';

const callback = '/api/auth/github/callback';
const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'Lifestitchr-Atlas', 'X-GitHub-Api-Version': '2022-11-28' };
const redirect = location => new Response(null, { status: 303, headers: { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });

export async function githubLinkRoute(request, env, url, providerFetch = (input, init) => globalThis.fetch(input, init)) {
  const key = request.method + ' ' + url.pathname;
  if (key === 'GET /api/account/github') {
    const user = await requireUser(request, env, { admin: true });
    const link = await env.DB.prepare('SELECT login FROM github_links WHERE user_id = ?').bind(user.id).first();
    return json({ login: link?.login ?? null, available: Boolean(env.GITHUB_OAUTH_CLIENT_ID && env.GITHUB_OAUTH_CLIENT_SECRET) });
  }
  if (key === 'DELETE /api/account/github') {
    const user = await requireUser(request, env, { admin: true, write: true });
    await env.DB.batch([
      env.DB.prepare('DELETE FROM github_links WHERE user_id = ?').bind(user.id),
      env.DB.prepare('DELETE FROM github_link_states WHERE user_id = ?').bind(user.id),
    ]);
    return json({ login: null });
  }
  if (key === 'POST /api/account/github/connect') {
    const user = await requireUser(request, env, { admin: true, write: true });
    if (!env.GITHUB_OAUTH_CLIENT_ID || !env.GITHUB_OAUTH_CLIENT_SECRET) throw new HttpError(503, 'GitHub linking is not configured yet.');
    const state = randomToken();
    await env.DB.prepare('DELETE FROM github_link_states WHERE expires_at <= unixepoch() OR user_id = ?').bind(user.id).run();
    await env.DB.prepare('INSERT INTO github_link_states VALUES (?, ?, ?, ?, unixepoch() + 600)')
      .bind(await digest(state), user.id, user.hash, safeReturn(url.searchParams.get('return'), env.APP_ORIGIN)).run();
    const params = new URLSearchParams({ client_id: env.GITHUB_OAUTH_CLIENT_ID, redirect_uri: env.APP_ORIGIN + callback, state });
    return json({ url: 'https://github.com/login/oauth/authorize?' + params });
  }
  if (key === 'GET ' + callback) {
    const user = await requireUser(request, env, { admin: true });
    const state = url.searchParams.get('state') || '';
    if (!/^[a-f0-9]{64}$/.test(state)) return redirect('/?github=expired');
    const info = await env.DB.prepare(`DELETE FROM github_link_states WHERE state_hash = ? AND user_id = ? AND session_hash = ?
      AND expires_at > unixepoch() RETURNING return_path`).bind(await digest(state), user.id, user.hash).first();
    if (!info) return redirect('/?github=expired');
    const target = new URL(info.return_path, env.APP_ORIGIN);
    const finish = result => { target.searchParams.set('github', result); return redirect(target.pathname + target.search + target.hash); };
    const code = url.searchParams.get('code');
    if (!code || code.length > 512) return finish('cancelled');
    let profile;
    try {
      const tokenResponse = await providerFetch('https://github.com/login/oauth/access_token', {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(7000), headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: env.GITHUB_OAUTH_CLIENT_ID, client_secret: env.GITHUB_OAUTH_CLIENT_SECRET, code, redirect_uri: env.APP_ORIGIN + callback }),
      });
      if (!tokenResponse.ok) throw new Error('Token exchange failed');
      const token = (await tokenResponse.json()).access_token;
      if (typeof token !== 'string' || !token) throw new Error('Missing token');
      const response = await providerFetch('https://api.github.com/user', { headers: { ...headers, Authorization: `Bearer ${token}` }, redirect: 'manual', signal: AbortSignal.timeout(7000) });
      if (!response.ok) throw new Error('Profile unavailable');
      profile = await response.json();
      if (!Number.isSafeInteger(profile.id) || profile.id < 1 || !/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(profile.login)) throw new Error('Invalid GitHub profile');
    } catch { return finish('unavailable'); }
    try {
      const linked = await env.DB.prepare(`INSERT INTO github_links(user_id, github_id, login)
        SELECT u.id, ?, ? FROM users u JOIN sessions s ON s.user_id = u.id
        WHERE u.id = ? AND u.role = 'admin' AND u.status = 'active' AND s.token_hash = ? AND s.expires_at > unixepoch()
        ON CONFLICT(user_id) DO UPDATE SET github_id = excluded.github_id, login = excluded.login RETURNING user_id`)
        .bind(profile.id, profile.login, user.id, user.hash).first();
      if (!linked) return finish('expired');
    } catch (error) {
      if (/unique/i.test(error.message)) return finish('already-linked');
      throw error;
    }
    return finish('connected');
  }
  return null;
}
