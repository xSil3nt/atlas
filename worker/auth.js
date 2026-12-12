import { preview, sandbox } from '../shared/preview-origins.js';
import { HttpError, json, readBytes } from './http.js';

const decoder = new TextDecoder();
const encoder = new TextEncoder();
const month = 30 * 24 * 60 * 60;
const discord = 'https://discord.com';
const discordApi = discord + '/api/v10';
const discordHeaders = { 'User-Agent': 'DiscordBot (https://atlas.shazin.dev, 2.0)' };
const callback = '/api/auth/discord/callback';

export function randomToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(value) {
  const bytes = typeof value === 'string'
    ? encoder.encode(value)
    : value instanceof ArrayBuffer
      ? new Uint8Array(value)
      : value;
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function digest(value) {
  return sha256Hex(value);
}

export async function bodyJson(request, maximum = 16000) {
  if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') {
    throw new HttpError(415, 'Send JSON.');
  }
  let value;
  try {
    value = JSON.parse(decoder.decode(await readBytes(request, maximum)));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, 'Invalid JSON.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'Expected an object.');
  return value;
}

function cookieName(env, name) {
  return env.APP_ORIGIN.startsWith('https://') ? '__Host-atlas-' + name : 'atlas-' + name;
}

function cookie(env, name, value, age) {
  const secure = env.APP_ORIGIN.startsWith('https://') ? '; Secure' : '';
  return `${cookieName(env, name)}=${value}; Max-Age=${age}; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

function readCookie(request, env, name) {
  const prefix = cookieName(env, name) + '=';
  const value = request.headers.get('Cookie')?.split(';').map(part => part.trim())
    .find(part => part.startsWith(prefix))?.slice(prefix.length);
  return value && /^[a-f0-9]{64}$/.test(value) ? value : null;
}

export function safeReturn(path, origin) {
  if (!path?.startsWith('/') || path.startsWith('//') || /[\\\u0000-\u0020]/u.test(path)) return '/';
  const url = new URL(path, origin);
  if (url.origin !== origin || url.pathname === '/api' || url.pathname.startsWith('/api/')) return '/';
  return url.pathname + url.search + url.hash;
}

function redirect(location, cookies = []) {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  for (const value of cookies) headers.append('Set-Cookie', value);
  return new Response(null, { status: 303, headers });
}

export async function rateLimit(env, key, maximum) {
  const bucket = Math.floor(Date.now() / 60000);
  const hashed = await digest(key);
  const row = await env.DB.prepare(`INSERT INTO rate_limits VALUES (?, ?, 1)
    ON CONFLICT(key, bucket) DO UPDATE SET requests = requests + 1
    WHERE requests < ? RETURNING requests`).bind(hashed, bucket, maximum).first();
  if (!row) throw new HttpError(429, 'Too many requests. Try again in a minute.', { 'Retry-After': '60' });
}

export const clientAddress = request => request.headers.get('CF-Connecting-IP') || 'local';

export async function session(request, env) {
  const token = readCookie(request, env, 'session');
  if (!token) return null;
  const hash = await digest(token);
  const user = await env.DB.prepare(`SELECT u.id, u.display_name, u.avatar, u.role
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > unixepoch() AND u.status = 'active'`).bind(hash).first();
  if (!user) return null;
  return { ...user, csrf: await digest('atlas-csrf:' + token), hash };
}

export async function requireUser(request, env, { admin = false, write = false } = {}) {
  const user = await session(request, env);
  if (!user) throw new HttpError(401, 'Sign in with Discord.');
  if (admin && user.role !== 'admin') throw new HttpError(403, 'Admin access is required.');
  if (write) {
    if (request.headers.get('Origin') !== env.APP_ORIGIN || request.headers.get('X-Atlas-CSRF') !== user.csrf) {
      throw new HttpError(403, 'Refresh Atlas and try again.');
    }
    await rateLimit(env, 'write:' + user.id, 60);
  }
  return user;
}

export function publicProfile(user) {
  return { id: user.id, name: user.display_name, avatar: user.avatar, role: user.role };
}

async function begin(request, env, url) {
  if (!env.DISCORD_CLIENT_ID || !env.DISCORD_CLIENT_SECRET) throw new HttpError(503, 'Discord sign-in is unavailable.');
  await rateLimit(env, 'oauth:' + clientAddress(request), 12);
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM oauth_states WHERE state_hash IN
      (SELECT state_hash FROM oauth_states WHERE expires_at <= unixepoch() ORDER BY expires_at LIMIT 40)`),
    env.DB.prepare(`DELETE FROM sessions WHERE token_hash IN
      (SELECT token_hash FROM sessions WHERE expires_at <= unixepoch() ORDER BY expires_at LIMIT 40)`),
    env.DB.prepare(`DELETE FROM rate_limits WHERE (key, bucket) IN
      (SELECT key, bucket FROM rate_limits WHERE bucket < unixepoch() / 60 - 1440 ORDER BY bucket LIMIT 40)`),
  ]);
  const state = randomToken();
  const nonce = randomToken();
  const returnPath = safeReturn(url.searchParams.get('return'), env.APP_ORIGIN);
  await env.DB.prepare('INSERT INTO oauth_states VALUES (?, ?, ?, unixepoch() + 600)')
    .bind(await digest(state), await digest(nonce), returnPath).run();
  const params = new URLSearchParams({
    client_id: env.DISCORD_CLIENT_ID, response_type: 'code', scope: 'identify',
    redirect_uri: env.APP_ORIGIN + callback,
    state: env.ATLAS_REHEARSAL === '1' && env.APP_ORIGIN === sandbox && request.headers.get('X-Atlas-Preview') === preview
      ? 'preview.' + state : state,
  });
  return redirect(discord + '/oauth2/authorize?' + params, [cookie(env, 'oauth', nonce, 600)]);
}

async function complete(request, env, url, providerFetch) {
  const nonce = readCookie(request, env, 'oauth');
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  // Discord only knows the sandbox callback. Return preview responses to the
  // fixed branch host, where the original HttpOnly nonce is available.
  if (env.ATLAS_REHEARSAL === '1' && env.APP_ORIGIN === sandbox && /^preview\.[a-f0-9]{64}$/.test(state)) {
    const target = new URL(callback, preview);
    target.searchParams.set('state', state.slice('preview.'.length));
    if (code && code.length <= 512) target.searchParams.set('code', code);
    return redirect(target.href);
  }
  if (!nonce || !state || !/^[a-f0-9]{64}$/.test(state)) return redirect('/?signin=expired');
  const info = await env.DB.prepare(`DELETE FROM oauth_states
    WHERE state_hash = ? AND nonce_hash = ? AND expires_at > unixepoch() RETURNING return_path`)
    .bind(await digest(state), await digest(nonce)).first();
  const cookies = [cookie(env, 'oauth', '', 0)];
  if (!info) return redirect('/?signin=expired', cookies);
  if (!code || code.length > 512) return redirect('/?signin=cancelled', cookies);
  let profile;
  let discordStep = 'token exchange';
  try {
    const signal = AbortSignal.timeout(7000);
    const token = await providerFetch(discordApi + '/oauth2/token', {
      method: 'POST', redirect: 'manual', signal,
      headers: { ...discordHeaders, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env.DISCORD_CLIENT_ID, client_secret: env.DISCORD_CLIENT_SECRET,
        grant_type: 'authorization_code', redirect_uri: env.APP_ORIGIN + callback, code,
      }),
    });
    if (!token.ok) throw new HttpError(token.status, 'Token exchange failed');
    const access = (await token.json()).access_token;
    if (typeof access !== 'string' || !access) throw new Error('Missing token');
    discordStep = 'profile fetch';
    const result = await providerFetch(discordApi + '/users/@me', {
      headers: { ...discordHeaders, Authorization: 'Bearer ' + access }, signal, redirect: 'manual',
    });
    if (!result.ok) throw new HttpError(result.status, 'Profile fetch failed');
    profile = await result.json();
    if (typeof profile.id !== 'string' || !/^\d{17,20}$/.test(profile.id) || typeof profile.username !== 'string') {
      throw new Error('Invalid Discord profile');
    }
  } catch (error) {
    console.warn('Discord sign-in failed.', discordStep, error instanceof HttpError ? error.status
      : /illegal invocation/i.test(error.message) ? 'invalid fetch receiver'
      : /redirect/i.test(error.message) ? 'unexpected redirect'
      : error.name);
    return redirect('/?signin=unavailable', cookies);
  }
  const defaultAvatar = profile.discriminator && profile.discriminator !== '0' && /^\d{4}$/.test(profile.discriminator)
    ? Number(profile.discriminator) % 5 : Number((BigInt(profile.id) >> 22n) % 6n);
  const avatar = typeof profile.avatar === 'string' && /^(a_)?[a-f\d]{32}$/.test(profile.avatar)
    ? `https://cdn.discordapp.com/avatars/${profile.id}/${profile.avatar}.${profile.avatar.startsWith('a_') ? 'gif' : 'png'}?size=128`
    : `https://cdn.discordapp.com/embed/avatars/${defaultAvatar}.png`;
  const displayName = String(profile.global_name || profile.username).trim().slice(0, 80) || 'Atlas player';
  const user = await env.DB.prepare(`INSERT INTO users(id, discord_id, display_name, avatar) VALUES (?, ?, ?, ?)
    ON CONFLICT(discord_id) DO UPDATE SET avatar = excluded.avatar
    WHERE users.status = 'active' RETURNING id, status`)
    .bind(randomToken(), profile.id, displayName, avatar).first();
  if (user?.status !== 'active') return redirect('/?signin=unavailable', cookies);
  const sessionToken = randomToken();
  const issued = await env.DB.prepare(`INSERT INTO sessions(token_hash, user_id, expires_at)
    SELECT ?, id, unixepoch() + ? FROM users WHERE id = ? AND status = 'active' RETURNING user_id`)
    .bind(await digest(sessionToken), month, user.id).first();
  if (!issued) return redirect('/?signin=unavailable', cookies);
  return redirect(info.return_path, [...cookies, cookie(env, 'session', sessionToken, month)]);
}

export async function authRoute(request, env, url, providerFetch = (input, init) => globalThis.fetch(input, init)) {
  const key = request.method + ' ' + url.pathname;
  if (key === 'GET /api/auth/discord') return begin(request, env, url);
  if (key === 'GET ' + callback) return complete(request, env, url, providerFetch);
  if (key === 'GET /api/me') {
    const user = await session(request, env);
    return json(user ? { user: publicProfile(user), csrf: user.csrf } : { user: null });
  }
  if (key === 'POST /api/logout') {
    const user = await requireUser(request, env, { write: true });
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(user.hash).run();
    return json({ user: null }, 200, { 'Set-Cookie': cookie(env, 'session', '', 0) });
  }
}
