// Pure service-worker routing and cache rules (unit-tested; bundled into sw.js).
// Policy: the worker serves ONLY the versioned app shell that the build listed
// (index, script, styles, manifest, icons). Every other request (API calls,
// rota images, blob: and data: URLs, other origins, non-GET, range requests)
// is left to the network and never stored. Nothing is cached at run time.

export interface PrecacheEntry {
  /** Relative to the worker scope, for example "./" or "./app.js". */
  url: string;
  /** Subresource integrity of the exact bytes the build produced ("sha256-<base64>"). */
  integrity: string;
}

export const CACHE_PREFIX = 'synclife-shell-';
export const MESSAGE_SKIP_WAITING = 'SYNCLIFE_SKIP_WAITING';
export const MESSAGE_GET_VERSION = 'SYNCLIFE_GET_VERSION';

const VERSION_PATTERN = /^[0-9a-f]{16}$/;
const INTEGRITY_PATTERN = /^sha256-[A-Za-z0-9+/]{43}=$/;
const RELATIVE_URL_PATTERN = /^\.\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*)?$/;

export function cacheNameFor(version: string): string {
  if (!VERSION_PATTERN.test(version)) throw new Error('Invalid shell version');
  return `${CACHE_PREFIX}${version}`;
}

/** Old shell caches to delete on activation (other origins' or apps' caches are never touched). */
export function staleCaches(names: readonly string[], current: string): string[] {
  return names.filter((name) => name.startsWith(CACHE_PREFIX) && name !== current);
}

/** Validates the build's precache list: relative, no traversal, no query, unique, with integrity. */
export function validatePrecache(entries: readonly PrecacheEntry[]): PrecacheEntry[] {
  const seen = new Set<string>();
  if (!entries.some((e) => e.url === './')) throw new Error('Precache must include the shell page "./"');
  return entries.map((entry) => {
    if (!RELATIVE_URL_PATTERN.test(entry.url) || entry.url.includes('..')) throw new Error(`Invalid precache URL: ${entry.url}`);
    if (!INTEGRITY_PATTERN.test(entry.integrity)) throw new Error(`Invalid integrity for ${entry.url}`);
    if (seen.has(entry.url)) throw new Error(`Duplicate precache URL: ${entry.url}`);
    seen.add(entry.url);
    return { url: entry.url, integrity: entry.integrity };
  });
}

export interface RequestLike {
  method: string;
  url: string;
  mode: string;
  headers?: { get(name: string): string | null };
}

export type FetchDecision = { kind: 'shell'; key: string } | { kind: 'network' };

const NETWORK: FetchDecision = { kind: 'network' };

/**
 * Decides whether the worker answers a request from the shell cache.
 * - Navigations to the scope root or index.html (any query, e.g. ?frame=mac) get the cached shell page.
 * - Same-origin GETs for an exact precached asset path (no query) get that asset.
 * - Everything else goes to the network untouched.
 */
export function createShellRouter(scopeUrl: string, entries: readonly PrecacheEntry[]) {
  const scope = new URL(scopeUrl);
  const keys = new Set(validatePrecache(entries).map((e) => new URL(e.url, scope).href));
  const shellKey = new URL('./', scope).href;
  const indexHref = new URL('./index.html', scope).href;
  return {
    keys: [...keys],
    decide(request: RequestLike): FetchDecision {
      if (request.method !== 'GET') return NETWORK;
      let url: URL;
      try {
        url = new URL(request.url);
      } catch {
        return NETWORK;
      }
      if (url.origin !== scope.origin) return NETWORK;
      if (request.headers?.get('range')) return NETWORK;
      const bare = `${url.origin}${url.pathname}`;
      if (request.mode === 'navigate') {
        return bare === shellKey || bare === indexHref ? { kind: 'shell', key: shellKey } : NETWORK;
      }
      if (url.search !== '' || bare === shellKey) return NETWORK;
      return keys.has(bare) ? { kind: 'shell', key: bare } : NETWORK;
    },
  };
}
