/**
 * SchoolHub Service Worker — W2 Conservative App-Shell Caching
 *
 * SECURITY & PRIVACY RULES:
 * - NEVER caches `/api/*`, `/api/auth/*`, `/api/sync/*`, or any Express API response.
 * - NEVER caches non-GET requests (POST, PUT, PATCH, DELETE, etc.).
 * - NEVER caches cross-origin private data, auth cookies, or upload/download traffic.
 * - Caches ONLY the public app shell, versioned static assets, approved icons, and offline.html.
 */

const CACHE_VERSION = 'schoolhub-shell-v1';
const OFFLINE_URL = '/offline.html';

const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/offline.html',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

const STATIC_ASSET_EXTENSIONS = /\.(?:js|mjs|css|woff2?|ttf|otf|png|jpg|jpeg|svg|webp|ico)$/i;

/**
 * Explicitly rejects any API, auth, sync, or sensitive request BEFORE cache lookup.
 */
function shouldBypassCache(request) {
  if (!request || request.method !== 'GET') {
    return true;
  }

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return true;
  }

  // Only handle same-origin HTTP(S) requests.
  if (url.origin !== self.location.origin) {
    return true;
  }

  const pathname = url.pathname;

  // Hard bypass for all backend API, auth, sync, health, and upload/download paths.
  if (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname.startsWith('/auth/') ||
    pathname.startsWith('/sync/') ||
    pathname.startsWith('/uploads/') ||
    pathname.startsWith('/downloads/')
  ) {
    return true;
  }

  // Never intercept service worker script itself.
  if (pathname === '/sw.js') {
    return true;
  }

  return false;
}

function isApprovedStaticAsset(pathname) {
  return (
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/icons/') ||
    pathname === '/manifest.webmanifest' ||
    pathname === OFFLINE_URL ||
    STATIC_ASSET_EXTENSIONS.test(pathname)
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('schoolhub-shell-') && key !== CACHE_VERSION)
            .map((oldKey) => caches.delete(oldKey)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Step 1: Hard bypass BEFORE any cache lookup.
  if (shouldBypassCache(request)) {
    return;
  }

  const url = new URL(request.url);

  // Step 2: Navigation requests (network-first, fallback to cached app shell, then offline.html).
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put('/index.html', copy)).catch(() => undefined);
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_VERSION);
          const shell = (await cache.match('/index.html')) || (await cache.match('/'));
          return shell || (await cache.match(OFFLINE_URL));
        }),
    );
    return;
  }

  // Step 3: Approved static assets only (cache-first for versioned assets, never caching API/dynamic data).
  if (isApprovedStaticAsset(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_VERSION).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) {
          return cached;
        }
        const response = await fetch(request);
        if (
          response &&
          response.ok &&
          response.type === 'basic' &&
          !response.headers.get('set-cookie') &&
          !(response.headers.get('cache-control') || '').toLowerCase().includes('no-store')
        ) {
          cache.put(request, response.clone()).catch(() => undefined);
        }
        return response;
      }),
    );
  }
});

// Expose helpers for deterministic unit testing in Node when imported in test harnesses.
if (typeof globalThis !== 'undefined') {
  globalThis.__SCHOOLHUB_SW_INTERNALS__ = {
    CACHE_VERSION,
    OFFLINE_URL,
    PRECACHE_URLS,
    shouldBypassCache,
    isApprovedStaticAsset,
  };
}
