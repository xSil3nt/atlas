import { digest } from '../worker/auth.js';

export const ORIGIN = 'https://atlas.shazin.dev';

export async function seedAccount(sql, { id, discordId, name, role = 'user', avatar = null, tokenChar, token }) {
  const sessionToken = token ?? tokenChar.repeat(64);
  sql.prepare('INSERT INTO users(id, discord_id, display_name, avatar, role) VALUES (?, ?, ?, ?, ?)')
    .run(id, discordId, name, avatar, role);
  sql.prepare('INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?, ?, unixepoch() + 3600)')
    .run(await digest(sessionToken), id);
  return {
    id,
    token: sessionToken,
    cookie: `__Host-atlas-session=${sessionToken}`,
    csrf: await digest('atlas-csrf:' + sessionToken),
  };
}

export function jsonRequest(path, { method = 'GET', auth = null, body, headers = {}, origin = ORIGIN } = {}) {
  const requestHeaders = { ...headers };
  if (auth) {
    requestHeaders.Cookie = auth.cookie;
    if (method !== 'GET' && method !== 'HEAD') {
      requestHeaders.Origin = origin;
      requestHeaders['X-Atlas-CSRF'] = auth.csrf;
    }
  }
  const isBinary = body instanceof Uint8Array || body instanceof Blob;
  if (body !== undefined && !isBinary) requestHeaders['Content-Type'] = 'application/json';
  return new Request(origin + path, {
    method,
    headers: requestHeaders,
    ...(body === undefined ? {} : { body: isBinary || typeof body === 'string' ? body : JSON.stringify(body) }),
  });
}

export async function callRoute(route, env, path, options = {}) {
  const request = jsonRequest(path, options);
  try {
    return await route(request, env, new URL(request.url));
  } catch (error) {
    if (error?.status) return Response.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
