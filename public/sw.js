const CACHE_NAME = 'atlas-shell-v5';
const PRECACHE_URLS = [
  '/',
  '/favicon.ico',
  '/manifest.webmanifest',
  '/icons/atlas.svg',
  '/icons/icon-512.png',
  '/icons/icon-192.png',
];

const BYPASS_PREFIXES = [
  '/api/auth',
  '/api/me',
  '/api/logout',
  '/api/account',
  '/api/decks',
  '/api/events',
  '/api/admin',
  '/api/shared-decks',
  '/api/atlas-upload',
  '/og',
];

const STATIC_PREFIXES = [
  '/assets/',
  '/tokens/',
  '/icons/',
  '/textures/',
  '/catalog-art/',
];

const STATIC_FILES = new Set([
  '/favicon.ico',
  '/catalog-fallback.json',
  '/manifest.webmanifest',
]);

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => Promise.allSettled(PRECACHE_URLS.map(url => cache.add(url))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys
          .filter(key => key.startsWith('atlas-shell-') && key !== CACHE_NAME)
          .map(key => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

async function networkFirst(request, fallbackUrl = null) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response.ok) {
      cache.put(request, response.clone()).catch(() => {});
      if (fallbackUrl && new URL(request.url).pathname === fallbackUrl) {
        cache.put(fallbackUrl, response.clone()).catch(() => {});
      }
    }
    return response;
  } catch (error) {
    const cached = await cache.match(request) || (fallbackUrl ? await cache.match(fallbackUrl) : null);
    if (cached) return cached;
    throw error;
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  const refresh = fetch(request).then(response => {
    if (response.ok) cache.put(request, response.clone()).catch(() => {});
    return response;
  }).catch(() => null);
  return cached || refresh;
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const path = url.pathname;
  if (BYPASS_PREFIXES.some(prefix => path === prefix || path.startsWith(prefix + '/'))) {
    return;
  }

  if (path === '/api/cards' && !url.searchParams.has('current')) {
    event.respondWith(networkFirst(request));
    return;
  }

  if (request.mode === 'navigate' && !path.startsWith('/api/')) {
    event.respondWith(networkFirst(request, '/'));
    return;
  }

  if (STATIC_FILES.has(path) || STATIC_PREFIXES.some(prefix => path.startsWith(prefix))) {
    event.respondWith(staleWhileRevalidate(request));
  }
});
