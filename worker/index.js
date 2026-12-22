import { legacyMode } from '../shared/modes.js';
import { identity } from '../shared/inventory.js';
import { cards, eventArtworkUrl, historicalCards, latestCatalogRecord, liveEditingEnabled } from './catalog.js';
import { uploadAtlas } from './upload.js';
import { HttpError, json } from './http.js';
import { authRoute, clientAddress, rateLimit } from './auth.js';
import { accountsRoute } from './accounts.js';
import { decksRoute, loadSharePreviewMeta, loadSharedDeck, serveDeckPreviewImage, serveSharePreviewImage, uploadSharePreview } from './decks.js';
import { eventsRoute, loadEventPreview } from './events.js';
import { deckPreview, eventPreview } from './deck-preview.js';
import { cardEditorRoute } from './card-editor.js';

function firstQueryCardName(params) {
  for (const key of ['deck', 'res']) {
    const encoded = params.get(key);
    if (!encoded) continue;
    try {
      const part = atob(encoded).split(';')[0];
      const sep = part?.lastIndexOf(':') ?? -1;
      if (sep > 0) return part.slice(0, sep);
    } catch {}
  }
  return null;
}

function querySectionCount(encoded) {
  if (!encoded) return 0;
  try {
    let total = 0;
    for (const part of atob(encoded).split(';')) {
      const sep = part.lastIndexOf(':');
      if (sep <= 0) continue;
      const count = Number(part.slice(sep + 1));
      if (Number.isSafeInteger(count) && count > 0) total += count;
    }
    return total;
  } catch {
    return 0;
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.hostname === 'atlasv2.shazin.dev') {
      url.hostname = 'atlas.shazin.dev';
      return Response.redirect(url.toString(), 308);
    }
    const path = url.pathname;
    try {
      if (path === '/api' || path.startsWith('/api/')) {
        if (env.APP_ORIGIN && url.origin !== env.APP_ORIGIN) throw new HttpError(404, 'Not found.');
        if (env.ATLAS_REHEARSAL === '1') {
          if (!/^https:\/\/atlas-v2-sandbox\.[a-z0-9-]+\.workers\.dev$|^http:\/\/127\.0\.0\.1:\d+$/.test(env.APP_ORIGIN)) {
            throw new HttpError(503, 'Sandbox origin is misconfigured.');
          }
          if (path.startsWith('/api/admin/cards') && !liveEditingEnabled(env)) {
            throw new HttpError(503, 'Live card editing is disabled on this staging worker.');
          }
        }
        if (env.ATLAS_PAUSE_WRITES === '1' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) && path !== '/api/logout') {
          throw new HttpError(503, 'Atlas is temporarily accepting reads only.', { 'Retry-After': '120' });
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
        if (path === '/api/share-preview') {
          if (request.method === 'POST') {
            if (request.headers.get('Origin') !== env.APP_ORIGIN) throw new HttpError(403, 'Open Atlas to generate a share preview.');
            await rateLimit(env, 'share-preview:' + clientAddress(request), 20);
          }
          return await uploadSharePreview(request, env);
        }
        return await authRoute(request, env, url) ?? await accountsRoute(request, env, url)
          ?? await decksRoute(request, env, url) ?? await eventsRoute(request, env, url)
          ?? await cardEditorRoute(request, env, url)
          ?? json({ error: 'Not found.' }, 404);
      }
      const ogDeck = /^\/og\/share\/([a-f0-9]{64})\.(jpg|png)$/.exec(path);
      if (ogDeck) {
        if (env.APP_ORIGIN && url.origin !== env.APP_ORIGIN) throw new HttpError(404, 'Not found.');
        return await serveDeckPreviewImage(request, env, ctx, ogDeck[1]);
      }
      const ogCard = /^\/og\/card\/([a-f0-9]{24})\.(jpg|png)$/.exec(path);
      if (ogCard) {
        if (env.APP_ORIGIN && url.origin !== env.APP_ORIGIN) throw new HttpError(404, 'Not found.');
        return await serveSharePreviewImage(request, env, ctx, ogCard[1]);
      }
      if (legacyMode(path) || path === '/share' || path.startsWith('/share/') || path === '/events' || path.startsWith('/events/')) {
        const html = await env.ASSETS.fetch(new Request(new URL('/', url), request));
        const shared = /^\/share\/([a-f0-9]{64})$/.exec(path);
        if (shared && request.method === 'GET' && url.origin === env.APP_ORIGIN) {
          const deck = env.DB ? await loadSharedDeck(env, shared[1]) : null;
          if (deck && !deck.previewRevision) {
            const coverPath = deck.cover || Object.keys(deck.contents?.main || {})[0] || Object.keys(deck.contents?.resource || {})[0];
            if (coverPath && deck.catalogSha) deck.imageUrl = eventArtworkUrl(env, deck.catalogSha, coverPath);
          }
          return deckPreview(html, deck, env.APP_ORIGIN, path);
        }
        if (path === '/share' && request.method === 'GET' && url.origin === env.APP_ORIGIN) {
          const name = (url.searchParams.get('name') || '').trim().slice(0, 80);
          const desc = (url.searchParams.get('desc') || '').trim().slice(0, 200);
          const mode = url.searchParams.get('mode') || 'normal';
          let cover = null;
          let catalogSha = null;
          let imageUrl = null;
          const firstName = firstQueryCardName(url.searchParams);
          if (firstName && env.DB) {
            try {
              const record = await latestCatalogRecord(env);
              if (record?.catalog) {
                const catalog = JSON.parse(record.catalog);
                const pool = [...Object.values(catalog.decks || {}).flat(), ...(catalog.resources || [])];
                const match = pool.find(card => card?.name === firstName);
                if (match) {
                  cover = identity(match);
                  catalogSha = record.sha;
                  imageUrl = eventArtworkUrl(env, record.sha, cover);
                }
              }
            } catch {}
          }
          const previewParam = (url.searchParams.get('p') || '').trim();
          const sharePreview = /^[a-f0-9]{24}$/.test(previewParam) && env.DB
            ? await loadSharePreviewMeta(env, previewParam)
            : null;
          const mainCount = querySectionCount(url.searchParams.get('deck'));
          const resourceCount = querySectionCount(url.searchParams.get('res'));
          const counts = (mainCount || resourceCount) ? { main: mainCount, resource: resourceCount } : null;
          return deckPreview(html, {
            name: name || 'Shared deck',
            description: desc,
            mode,
            cover,
            catalogSha,
            imageUrl,
            counts,
            ...(sharePreview || {}),
          }, env.APP_ORIGIN, path + url.search);
        }
        const eventMatch = /^\/events\/([a-f0-9]{64})$/.exec(path);
        if (eventMatch && request.method === 'GET' && url.origin === env.APP_ORIGIN) {
          const event = env.DB ? await loadEventPreview(env, eventMatch[1]) : null;
          return eventPreview(html, event, env.APP_ORIGIN, path);
        }
        if ((path === '/events' || path === '/events/') && request.method === 'GET' && url.origin === env.APP_ORIGIN) {
          return eventPreview(html, { isIndex: true }, env.APP_ORIGIN, path);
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
