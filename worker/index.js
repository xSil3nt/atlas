import { legacyMode } from '../shared/modes.js';
import { cards, historicalCards } from './catalog.js';
import { uploadAtlas } from './upload.js';
import { HttpError, json } from './http.js';
import { authRoute, clientAddress, rateLimit } from './auth.js';
import { accountsRoute } from './accounts.js';
import { decksRoute } from './decks.js';
import { eventsRoute } from './events.js';
import { eventDecksRoute } from './event-decks.js';
import { deckPreview } from './deck-preview.js';
import { eventRoundsRoute } from './event-rounds.js';
import { cardEditorRoute } from './card-editor.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (path === '/api' || path.startsWith('/api/')) {
        if (env.APP_ORIGIN && url.origin !== env.APP_ORIGIN) throw new HttpError(404, 'Not found.');
        if (env.ATLAS_REHEARSAL === '1') {
          if (!/^https:\/\/atlas-v2-sandbox\.[a-z0-9-]+\.workers\.dev$|^http:\/\/127\.0\.0\.1:\d+$/.test(env.APP_ORIGIN)) {
            throw new HttpError(503, 'Atlas rehearsal origin is misconfigured.');
          }
          if (path.startsWith('/api/admin/cards')) throw new HttpError(503, 'Live card editing is disabled in this rehearsal.');
        }
        if (env.ATLAS_PAUSE_WRITES === '1' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) && path !== '/api/logout') {
          throw new HttpError(503, 'Atlas is temporarily accepting reads only.', { 'Retry-After': '120' });
        }
        if (env.ATLAS_PAUSE_POLLING === '1' && /^\/api\/events\/[a-f0-9]{64}\/status$/.test(path)) {
          throw new HttpError(503, 'Automatic event updates are paused. Refresh the event manually.', { 'Retry-After': '120' });
        }
        if (path === '/api/cards') {
          if (request.method !== 'GET') throw new HttpError(405, 'Use GET to load cards.');
          return await cards(request, env);
        }
        const revision = /^\/api\/cards\/([a-f0-9]{40})$/.exec(path);
        if (revision && request.method === 'GET') return await historicalCards(request, env, revision[1]);
        if (path === '/api/atlas-upload') {
          if (request.method === 'POST') {
            if (request.headers.get('Origin') !== env.APP_ORIGIN) throw new HttpError(403, 'Open Atlas to upload a sheet.');
            await rateLimit(env, 'upload:' + clientAddress(request), 10);
          }
          return await uploadAtlas(request, env);
        }
        return await authRoute(request, env, url) ?? await accountsRoute(request, env, url)
          ?? await decksRoute(request, env, url) ?? await eventsRoute(request, env, url)
          ?? await eventDecksRoute(request, env, url) ?? await eventRoundsRoute(request, env, url)
          ?? await cardEditorRoute(request, env, url)
          ?? json({ error: 'Not found.' }, 404);
      }
      if (legacyMode(path) || path.startsWith('/share/') || path.startsWith('/verify/')) {
        const html = await env.ASSETS.fetch(new Request(new URL('/', url), request));
        const shared = /^\/share\/([a-f0-9]{64})$/.exec(path);
        if (shared && request.method === 'GET' && url.origin === env.APP_ORIGIN) {
          const api = new URL('/api/shared-decks/' + shared[1], url);
          let deck = null;
          try {
            const response = await decksRoute(new Request(api), env, api);
            if (response?.ok) deck = (await response.json()).deck;
          } catch (error) {
            if (!(error instanceof HttpError) || error.status !== 404) throw error;
          }
          return deckPreview(html, deck, env.APP_ORIGIN, path);
        }
        if (path.startsWith('/verify/')) {
          const headers = new Headers(html.headers);
          headers.set('X-Robots-Tag', 'noindex');
          headers.set('Referrer-Policy', 'no-referrer');
          headers.set('Cache-Control', 'no-store');
          return new Response(html.body, { status: html.status, headers });
        }
        return html;
      }
      return env.ASSETS.fetch(request);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status, error.headers);
      console.error('Atlas request failed.', error.name);
      return json({ error: 'Atlas is temporarily unavailable.' }, 503);
    }
  }
};
