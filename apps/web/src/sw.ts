// SYNC LIFE service worker (bundled to dist/sw.js by scripts/build.ts).
// - install: downloads the build's app-shell list with Subresource Integrity, so
//   a half-deployed or tampered file fails the install and the old version stays.
// - activate: deletes older synclife-shell-* caches and takes control.
// - fetch: answers only shell requests from the cache (see sw-logic.ts); API
//   calls, rota images and everything else go to the network and are never stored.
// - updates never activate on their own: the page asks (SKIP_WAITING) after the
//   user accepts, so a reload never interrupts unsaved work.
import { cacheNameFor, createShellRouter, MESSAGE_GET_VERSION, MESSAGE_SKIP_WAITING, staleCaches, type PrecacheEntry } from './sw-logic';

declare const __SW_VERSION__: string;
declare const __SW_PRECACHE__: PrecacheEntry[];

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
const router = createShellRouter(sw.registration.scope, __SW_PRECACHE__);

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
      for (const name of staleCaches(await caches.keys(), CACHE)) await caches.delete(name);
      await sw.clients.claim();
    })(),
  );
});

sw.addEventListener('fetch', (event) => {
  const decision = router.decide(event.request);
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
