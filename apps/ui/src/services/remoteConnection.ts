// "Household server": a self-hosted SYNC LIFE server reached over HTTPS.
//
// @synclife/sync's createRemoteConnection({ baseUrl, secureStorage, fetch?, now?, store? })
// returns { auth, pairing, repository, backup, close }: the contract adapters over
// HTTP + server-sent events. The UI wraps the repository (repositoryV2) and treats
// it exactly like the demo's. Tests can supply their own factory.
//
// Two things are added here, on the UI side of that boundary:
//  * Each server gets its OWN namespace for the session token (secure storage) and for
//    the sync cache and offline queue (IndexedDB database), derived from a SHA-256 of
//    its address. Trying another server therefore never reads, overwrites or wipes the
//    current server's session or queue (ISS-030). @synclife/sync uses one fixed key and
//    one database for every server; see docs/contract-proposals/ui-008.
//  * The fetch handed to @synclife/sync is observed, so a failure can be explained
//    (ISS-032): the device is offline, the server can't be reached (DNS, TLS, refused,
//    timed out, or blocked by the page's connect-src), or the server answered with an
//    error. The transport itself reports all of the first group as `offline`.
import { createIndexedDbKeyValueStore, createMemoryKeyValueStore, createRemoteConnection, sha256Hex, STREAM_PATH } from '@synclife/sync';
import type { KeyValueStore } from '@synclife/sync';
import { err, ok } from '@synclife/contracts';
import type { AuthAdapter, ContractError, PairingAdapter, RepositoryAdapter, Result, SecureStorage } from '@synclife/contracts';
import type { AppConnection, ConnectionProblem } from './connection';
import { upgradeRepository, type UiRepository } from './repositoryV2';

export interface RemoteConnectionOptions {
  baseUrl: string;
  secureStorage: SecureStorage;
  fetch?: typeof fetch;
  now?: () => Date;
  /** Cache and offline queue of this server only. */
  store?: KeyValueStore;
}

export interface RemoteConnection {
  auth: AuthAdapter;
  pairing: PairingAdapter;
  repository: RepositoryAdapter;
  close(): void;
}

export type RemoteConnectionFactory = (options: RemoteConnectionOptions) => RemoteConnection;

const defaultFactory: RemoteConnectionFactory = (options) => createRemoteConnection(options);
let override: RemoteConnectionFactory | null = null;

/** Tests can supply the factory explicitly (null restores @synclife/sync's). */
export function setRemoteConnectionFactory(factory: RemoteConnectionFactory | null): void {
  override = factory;
}

function findFactory(): RemoteConnectionFactory {
  return override ?? defaultFactory;
}

/** Household servers are supported in this build (kept for the account form's hint). */
export function remoteConnectionAvailable(): boolean {
  return true;
}

// ---------------------------------------------------------------- per-server namespaces

/** 128-bit namespace of a normalised server address (also a valid secure-storage key part). */
export function serverNamespace(baseUrl: string): string {
  return sha256Hex(`synclife-server:${baseUrl}`).slice(0, 32);
}

/**
 * Secure storage seen through one server's namespace: `key` is stored as `key:<namespace>`.
 * Keys stay inside the platform's pattern ([A-Za-z0-9._:-], at most 128 characters).
 * `clear()` removes only keys written through this view.
 */
export function namespacedSecureStorage(inner: SecureStorage, namespace: string): SecureStorage {
  const written = new Set<string>();
  const k = (key: string) => `${key}:${namespace}`;
  return {
    // The same protection as the platform storage underneath (ADR-020 decides on it).
    ...(inner.protection !== undefined ? { protection: inner.protection } : {}),
    get: (key) => inner.get(k(key)),
    async set(key, value) {
      written.add(key);
      await inner.set(k(key), value);
    },
    async delete(key) {
      written.delete(key);
      await inner.delete(k(key));
    },
    async clear() {
      for (const key of [...written]) await inner.delete(k(key));
      written.clear();
    },
  };
}

/** This server's cache and queue: its own IndexedDB database where available, else memory (not durable). */
function storeFor(namespace: string): KeyValueStore {
  return (globalThis as { indexedDB?: unknown }).indexedDB ? createIndexedDbKeyValueStore(`synclife-sync-${namespace}`) : createMemoryKeyValueStore();
}

// ---------------------------------------------------------------- failure diagnosis (ISS-032)

/** What the last request to the server ended with (never the request or response content). */
export type FetchOutcome = { kind: 'network' } | { kind: 'timeout' } | { kind: 'http'; status: number; json: boolean };

export interface ObservedFetch {
  fetch: typeof fetch;
  last(): FetchOutcome | null;
}

/** Wraps fetch to remember how the last request ended. The realtime stream is not counted (it is stopped on purpose). */
export function observeFetch(inner: typeof fetch): ObservedFetch {
  let last: FetchOutcome | null = null;
  const wrapped = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const counted = !url.includes(STREAM_PATH);
    try {
      const res = await inner(input, init);
      if (counted) last = { kind: 'http', status: res.status, json: /\bjson\b/i.test(res.headers.get('content-type') ?? '') };
      return res;
    } catch (e) {
      if (counted) last = init?.signal?.aborted ? { kind: 'timeout' } : { kind: 'network' };
      throw e;
    }
  }) as typeof fetch;
  return { fetch: wrapped, last: () => last };
}

const deviceOffline = () => (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine === false;

/**
 * Why a request to a household server failed, or null when the error is the server's
 * own answer (wrong password, invalid input, conflict ...). `offline` from the transport
 * covers the device being offline and the server being unreachable; the observed fetch
 * and navigator.onLine tell them apart.
 */
export function diagnose(error: ContractError, last: FetchOutcome | null, offline: boolean = deviceOffline()): ConnectionProblem | null {
  // v0.3 (ui-008): the transport says why. Its reasons are used as they are.
  const fromReason = problemFromReason(error, offline);
  if (fromReason !== undefined) return fromReason;
  // FALLBACK for a transport without ui-008 reasons (sync before Stream C's sprint 4 change):
  // inferred from the observed fetch. Delete with observeFetch once every transport sets `reason`.
  if (error.code === 'offline') {
    if (offline) return 'device-offline';
    return 'unreachable';
  }
  if (error.code !== 'unknown' || error.reason) return null;
  if (last?.kind === 'network' || last?.kind === 'timeout') return offline ? 'device-offline' : 'unreachable';
  if (last?.kind === 'http') {
    if (last.status >= 500) return 'server-error';
    // A SYNC LIFE server always answers JSON; anything else (a web page, a 404) is another kind of server.
    if (!last.json || last.status === 404 || last.status === 405) return 'not-synclife';
    return 'server-error';
  }
  return null;
}

/**
 * The transport's own reason (contract v0.3 KnownErrorReason, ui-008), or undefined when it gave
 * none of these. `network` and `timeout` while the device reports no network are the device's.
 */
export function problemFromReason(error: Pick<ContractError, 'reason' | 'status'>, offline: boolean = deviceOffline()): ConnectionProblem | null | undefined {
  switch (error.reason) {
    case 'device_offline':
      return 'device-offline';
    case 'network':
    case 'timeout':
      return offline ? 'device-offline' : 'unreachable';
    case 'server_error':
      return 'server-error';
    case 'bad_response':
      return 'not-synclife';
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------- connection

export function createServerConnection(baseUrl: string, secureStorage: SecureStorage, now: () => Date = () => new Date()): Result<AppConnection> {
  const factory = findFactory();
  const namespace = serverNamespace(baseUrl);
  const observed = observeFetch((input, init) => globalThis.fetch(input, init));
  let remote: RemoteConnection;
  try {
    remote = factory({ baseUrl, secureStorage: namespacedSecureStorage(secureStorage, namespace), fetch: observed.fetch, now, store: storeFor(namespace) });
  } catch {
    return err('invalid', 'That server address can’t be used.');
  }
  let repo: UiRepository | null = null;
  const host = (() => {
    try {
      return new URL(baseUrl).host;
    } catch {
      return baseUrl;
    }
  })();
  return ok({
    mode: 'server',
    label: host,
    auth: remote.auth,
    pairing: remote.pairing,
    async openRepository() {
      repo ??= upgradeRepository(remote.repository, { now });
      await repo.start();
      const session = await repo.getSession();
      return session.ok ? ok(repo) : session;
    },
    diagnose: (error) => diagnose(error, observed.last()),
    close() {
      repo?.dispose();
      remote.close();
    },
  });
}
