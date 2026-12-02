// SYNC LIFE service worker (bundled to dist/sw.js by scripts/build.ts).
// - install: downloads the build's app-shell list with Subresource Integrity, so
//   a half-deployed or tampered file fails the install and the old version stays.
// - activate: deletes older synclife-shell-* caches and takes control.
// - fetch: answers shell requests from the cache (see sw-logic.ts). Builds with
//   on-device OCR: OCR files are fetched on first use with Subresource Integrity,
//   kept in a separate versioned cache and re-verified each time they are served.
//   API calls, rota images and everything else go to the network and are never stored.
// - updates never activate on their own: the page asks (SKIP_WAITING) after the
//   user accepts, so a reload never interrupts unsaved work.
import {
  cacheNameFor,
  createShellRouter,
  integrityMatches,
  MESSAGE_GET_VERSION,
  MESSAGE_SKIP_WAITING,
  ocrCacheNameFor,
  staleCaches,
  type PrecacheEntry,
} from './sw-logic';

declare const __SW_VERSION__: string;
declare const __SW_PRECACHE__: PrecacheEntry[];
/** OCR files (never precached); empty in builds without OCR. */
declare const __SW_OCR_ASSETS__: PrecacheEntry[];
declare const __SW_OCR_VERSION__: string | null;

interface ExtendableEventLike extends Event {
  waitUntil(promise: Promise<unknown>): void;
}
interface FetchEventLike extends ExtendableEventLike {
  readonly request: Request;
  respondWith(response: Promise<Response>): void;
}
interface ExtendableMessageEventLike extends ExtendableEventLike {
  readonly data: unknown;
  readonly ports: readonly MessagePort[];
}
interface ServiceWorkerScopeLike {
  readonly registration: { readonly scope: string };
  skipWaiting(): Promise<void>;
  readonly clients: { claim(): Promise<void> };
  addEventListener(type: 'install' | 'activate', listener: (event: ExtendableEventLike) => void): void;
  addEventListener(type: 'fetch', listener: (event: FetchEventLike) => void): void;
  addEventListener(type: 'message', listener: (event: ExtendableMessageEventLike) => void): void;
}

const sw = self as unknown as ServiceWorkerScopeLike;
const VERSION = __SW_VERSION__;
const CACHE = cacheNameFor(VERSION);
const OCR_CACHE = __SW_OCR_VERSION__ ? ocrCacheNameFor(__SW_OCR_VERSION__) : null;
const router = createShellRouter(sw.registration.scope, __SW_PRECACHE__, __SW_OCR_ASSETS__);

async function precache(): Promise<void> {
  const cache = await caches.open(CACHE);
  try {
    await Promise.all(
      __SW_PRECACHE__.map(async (entry) => {
        const url = new URL(entry.url, sw.registration.scope).href;
        const response = await fetch(url, { cache: 'reload', credentials: 'same-origin', redirect: 'error', integrity: entry.integrity });
        if (!response.ok) throw new Error(`Precache failed (${response.status})`);
        await cache.put(url, response);
      }),
    );
  } catch (error) {
    await caches.delete(CACHE);
    throw error;
  }
}

sw.addEventListener('install', (event) => {
  event.waitUntil(precache());
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of staleCaches(await caches.keys(), CACHE, OCR_CACHE)) await caches.delete(name);
      await sw.clients.claim();
    })(),
  );
});

/** An OCR file: the verified cached copy, else the network with SRI (stored only once verified). */
async function ocrResponse(cacheName: string, key: string, integrity: string): Promise<Response> {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(key);
  if (hit) {
    if (await integrityMatches(await hit.clone().arrayBuffer(), integrity, crypto.subtle)) return hit;
    await cache.delete(key); // corrupted or tampered: never served, fetched again below
  }
  // integrity makes fetch read and check the whole body before resolving; a mismatch rejects.
  const response = await fetch(key, { integrity, cache: 'no-cache', credentials: 'same-origin', redirect: 'error' });
  if (response.ok) await cache.put(key, response.clone());
  return response;
}

sw.addEventListener('fetch', (event) => {
  const decision = router.decide(event.request);
  if (decision.kind === 'ocr') {
    if (OCR_CACHE) event.respondWith(ocrResponse(OCR_CACHE, decision.key, decision.integrity));
    return;
  }
  if (decision.kind !== 'shell') return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(decision.key);
      // A miss (cache evicted by the browser) falls back to the network without storing.
      return hit ?? fetch(event.request);
    })(),
  );
});

sw.addEventListener('message', (event) => {
  const type = typeof event.data === 'object' && event.data !== null ? (event.data as { type?: unknown }).type : undefined;
  if (type === MESSAGE_SKIP_WAITING) event.waitUntil(sw.skipWaiting());
  else if (type === MESSAGE_GET_VERSION) event.ports[0]?.postMessage({ version: VERSION });
});
