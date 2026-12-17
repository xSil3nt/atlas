import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { cpSync } from 'node:fs';
import { legacyMode } from './shared/modes.js';
import { buildCardCatalog, MAX_ATLAS_UPLOAD_BYTES } from './shared/catalog.js';
import { repoUrl } from './shared/cards-source.js';
import { uploadAtlas } from './worker/upload.js';
import { HttpError } from './worker/http.js';

function sendJson(res, status, body, extraHeaders = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  for (const [key, value] of Object.entries(extraHeaders)) {
    res.setHeader(key, value);
  }
  res.end(JSON.stringify(body));
}

async function handleCards(req, res) {
  if (req.method !== 'GET') {
    return sendJson(res, 405, { error: 'Use GET to load cards.' }, { Allow: 'GET' });
  }
  let meta;
  try {
    const response = await fetch(repoUrl('metadata.json'), { headers: { Accept: 'application/json' } });
    if (!response.ok) {
      return sendJson(res, 502, { error: `metadata fetch ${response.status}`, detail: await response.text() });
    }
    meta = await response.json();
  } catch (error) {
    return sendJson(res, 502, { error: error.message });
  }
  try {
    return sendJson(res, 200, buildCardCatalog(meta, repoUrl));
  } catch (error) {
    return sendJson(res, 502, { error: error.message });
  }
}

async function readUploadBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    chunks.push(buf);
    if (size > MAX_ATLAS_UPLOAD_BYTES) break;
  }
  return Buffer.concat(chunks, size);
}

async function handleAtlasUpload(req, res) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) headers.set(key, value.join(', '));
    else if (typeof value === 'string') headers.set(key, value);
  }
  const readBody = req.method === 'POST'
    && headers.get('Content-Type') === 'application/octet-stream'
    && !(Number(headers.get('Content-Length')) > MAX_ATLAS_UPLOAD_BYTES);
  const body = readBody ? await readUploadBody(req) : undefined;
  const webRequest = new Request('http://127.0.0.1/api/atlas-upload', {
    method: req.method,
    headers,
    ...(body !== undefined ? { body } : {}),
  });
  try {
    const response = await uploadAtlas(webRequest, process.env);
    res.statusCode = response.status;
    for (const [key, value] of response.headers.entries()) {
      res.setHeader(key, value);
    }
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    if (error instanceof HttpError) {
      return sendJson(res, error.status, { error: error.message }, error.headers || {});
    }
    throw error;
  }
}

function localApi() {
  const middleware = (req, res, next) => {
    const path = req.url.split('?')[0];
    if (legacyMode(path) !== null) {
      req.url = '/index.html' + req.url.slice(path.length);
      next();
      return;
    }
    const handler = { '/api/cards': handleCards, '/api/atlas-upload': handleAtlasUpload }[path];
    if (!handler) return next();
    Promise.resolve(handler(req, res)).catch(() => sendJson(res, 500, { error: 'Local API failed' }));
  };
  return {
    name: 'atlas-local-api',
    configureServer(server) { server.middlewares.use(middleware); },
    configurePreviewServer(server) { server.middlewares.use(middleware); },
  };
}

export default defineConfig({
  root: import.meta.dirname,
  appType: 'spa',
  plugins: [
    localApi(),
    {
      name: 'atlas-token-assets',
      closeBundle() {
        cpSync(resolve(import.meta.dirname, 'tokens'), resolve(import.meta.dirname, 'dist/tokens'), { recursive: true });
      },
    },
  ],
  build: {
    rollupOptions: {
      input: resolve(import.meta.dirname, 'index.html'),
    },
  },
});
