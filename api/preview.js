import { preview, sandbox } from '../shared/preview-origins.js';

export const config = { api: { bodyParser: false } };

const MAX_PREVIEW_BODY_BYTES = 4 * 1024 * 1024;
const FORWARD_REQUEST_HEADERS = [
  ['x-atlas-csrf', 'X-Atlas-CSRF'],
  ['content-type', 'Content-Type'],
  ['x-atlas-operation', 'X-Atlas-Operation'],
  ['x-atlas-base-sha', 'X-Atlas-Base-SHA'],
  ['x-atlas-path', 'X-Atlas-Path'],
  ['x-atlas-sha256', 'X-Atlas-SHA256'],
];

async function readBody(req, maxBytes = MAX_PREVIEW_BODY_BYTES) {
  if (req.body != null) {
    return typeof req.body === 'string' || Buffer.isBuffer(req.body) ? req.body : JSON.stringify(req.body);
  }
  if (typeof req?.[Symbol.asyncIterator] !== 'function') return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) {
      throw Object.assign(new Error('Request body is too large.'), { status: 413 });
    }
    chunks.push(buffer);
  }
  return size ? Buffer.concat(chunks, size) : null;
}

export function isPreview(env) {
  return env.VERCEL_ENV === 'preview' && env.VERCEL_GIT_COMMIT_REF === 'atlas-v2';
}

export async function forward(req, res, path, env = process.env, send = fetch) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const host = req.headers.host;
  if (!isPreview(env) || !host || ![preview, 'https://' + env.VERCEL_URL].includes('https://' + host)
    || !/^(?:me|logout|auth|account|decks|events|admin|shared-decks|cards)(?:\/[a-zA-Z0-9_-]+)*$/.test(path)) {
    return res.status(404).json({ error: 'Preview unavailable.' });
  }
  const url = new URL('/api/' + path, sandbox);
  for (const [key, value] of Object.entries(req.query || {})) {
    if (key !== 'route' && typeof value === 'string') url.searchParams.set(key, value);
  }
  const headers = new Headers();
  const init = { method: req.method, redirect: 'manual', headers };
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    if (req.headers.origin !== 'https://' + host) return res.status(403).json({ error: 'Invalid request origin.' });
    headers.set('Origin', sandbox);
    for (const [incoming, outgoing] of FORWARD_REQUEST_HEADERS) {
      if (req.headers[incoming]) headers.set(outgoing, req.headers[incoming]);
    }
    try {
      const body = await readBody(req);
      if (body !== null) init.body = body;
    } catch (error) {
      if (error?.status === 413) return res.status(413).json({ error: 'Request body is too large.' });
      return res.status(400).json({ error: 'Could not read request body.' });
    }
  }
  if (path === 'auth/discord') {
    // The nonce and session must both be set on the stable branch hostname.
    if ('https://' + host !== preview) {
      res.setHeader('Location', preview + url.pathname + url.search);
      return res.status(303).end();
    }
    headers.set('X-Atlas-Preview', preview);
  }
  const cookies = (req.headers.cookie || '').split(';').map(value => value.trim())
    .filter(value => /^__Host-atlas-(session|oauth)=[a-f0-9]{64}$/.test(value));
  if (cookies.length) headers.set('Cookie', cookies.join('; '));
  const upstream = await send(url, init);
  for (const key of ['content-type', 'content-disposition', 'location', 'retry-after']) {
    if (upstream.headers.has(key)) res.setHeader(key, upstream.headers.get(key));
  }
  const issued = upstream.headers.getSetCookie().filter(value => /^__Host-atlas-(session|oauth)=/.test(value));
  if (issued.length) res.setHeader('Set-Cookie', issued);
  return res.status(upstream.status).end(Buffer.from(await upstream.arrayBuffer()));
}

export default function handler(req, res) {
  return forward(req, res, req.query.route || '');
}
