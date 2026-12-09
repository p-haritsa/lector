/* Lector service worker.
 *
 * Two jobs:
 *  1. Make the app work with no network at all (cache-first for everything we own).
 *  2. Add COOP/COEP headers to navigations so WebAssembly threads are available
 *     even on a static host that cannot set headers. Without this, synthesis
 *     falls back to a single thread and runs several times slower.
 */
const CACHE = 'lector-v3';

// Everything is resolved against this worker's own location, so the app can be
// served from a web root or from a sub-path such as /lector/ on GitHub Pages.
const BASE = new URL('./', self.location).href;
const at = (p) => new URL(p, BASE).href;

// Big WASM payloads that must be present for offline synthesis.
const CORE = [
  './',
  'index.html',
  'manifest.webmanifest',
  'piper/piper_phonemize.wasm',
  'piper/piper_phonemize.data.wasm',
  // ONNX Runtime loads exactly one of these per session: the threaded build on
  // an isolated page, which this worker guarantees, and the other otherwise.
  // Both are pre-cached because synthesis cannot start without the right one.
  'ort/ort-wasm-simd.wasm',
  'ort/ort-wasm-simd-threaded.wasm',
  'icons/icon.svg',
].map(at);

// Deliberately NOT pre-cached: samples/*.mp3 (1.4 MB over 54 files), which are
// cached as they are played.

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then(async (c) => {
      await Promise.allSettled(CORE.map((u) => c.add(new Request(u, { cache: 'reload' }))));
      await self.skipWaiting();
    }),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

/** Re-serve a response with the isolation headers attached. */
function isolate(res) {
  if (!res || res.status === 0) return res;
  const h = new Headers(res.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'credentialless');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;

  // navigations: network first (so updates land), cache as fallback, always isolated
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        const c = await caches.open(CACHE);
        void c.put(at('index.html'), fresh.clone());
        return isolate(fresh);
      } catch {
        const cached = (await caches.match(req)) || (await caches.match(at('index.html')));
        return cached ? isolate(cached) : new Response('Offline and not cached yet.', { status: 503 });
      }
    })());
    return;
  }

  if (!sameOrigin) return; // voice downloads go straight to the network

  // our own assets: cache first, then fill the cache in the background
  event.respondWith((async () => {
    const cached = await caches.match(req);
    if (cached) return isolate(cached);
    try {
      const res = await fetch(req);
      if (res.ok && res.type === 'basic') {
        const c = await caches.open(CACHE);
        void c.put(req, res.clone());
      }
      return isolate(res);
    } catch {
      return new Response('Offline', { status: 503 });
    }
  })());
});
