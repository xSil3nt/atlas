import { legacyMode } from '../shared/modes.js';
import { cards } from './catalog.js';
import { uploadAtlas } from './upload.js';
import { HttpError, json } from './http.js';
import { authRoute, clientAddress, rateLimit } from './auth.js';
import { accountsRoute } from './accounts.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (path === '/api' || path.startsWith('/api/')) {
        if (env.APP_ORIGIN && url.origin !== env.APP_ORIGIN) throw new HttpError(404, 'Not found.');
        if (path === '/api/cards') {
          if (request.method !== 'GET') throw new HttpError(405, 'Use GET to load cards.');
          return await cards(request, env);
        }
        if (path === '/api/atlas-upload') {
          if (request.method === 'POST') {
            if (request.headers.get('Origin') !== env.APP_ORIGIN) throw new HttpError(403, 'Open Atlas to upload a sheet.');
            await rateLimit(env, 'upload:' + clientAddress(request), 10);
          }
          return await uploadAtlas(request, env);
        }
        return await authRoute(request, env, url) ?? await accountsRoute(request, env, url)
          ?? json({ error: 'Not found.' }, 404);
      }
      if (legacyMode(path) || path.startsWith('/share/') || path.startsWith('/verify/')) {
        return env.ASSETS.fetch(new Request(new URL('/index.html', url), request));
      }
      return env.ASSETS.fetch(request);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status, error.headers);
      console.error('Atlas request failed.', error.name);
      return json({ error: 'Atlas is temporarily unavailable.' }, 503);
    }
  }
};
