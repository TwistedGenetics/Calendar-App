// A signed-in connection to a sync backend: AuthAdapter + PairingAdapter +
// RepositoryAdapterV2 sharing one transport, one cache and one session token.
//   createRemoteConnection  -> the self-hosted server over HTTP + Server-Sent Events
//   createLocalConnection   -> the in-process backend (demo, tests), same behaviour
// The session token lives only in the platform's SecureStorage (never in the
// cache, localStorage or a URL) and never crosses the Auth/Pairing interfaces.
import { PASSWORD_MIN_LENGTH, err, ok } from '@synclife/contracts';
import type {
  AccountInfo,
  AuthAdapter,
  BackupAdapter,
  AuthSession,
  PairingAdapter,
  Result,
  SecureStorage,
  Session,
  UserId,
} from '@synclife/contracts';
import type { HouseholdBackup, MemoryBackend, RestoreSummary } from '../backend/types';
import { sha256Hex } from '../core/crypto';
import { clone, isPlainObject, isUuid, randomUuid } from '../util';
import { createEventStream } from './event-stream';
import type { EventStream } from './event-stream';
import { createHttpTransport, normaliseBaseUrl } from './http-transport';
import type { HttpTransport } from './http-transport';
import { createMemoryKeyValueStore } from './kv';
import type { KeyValueStore } from './kv';
import { createIndexedDbKeyValueStore } from './kv-indexeddb';
import { createSyncClient } from './sync-client';
import type { SyncClient } from './sync-client';
import { createInProcessTransport } from './transport';
import type { InProcessTransport, SyncTransport } from './transport';

/** SecureStorage key of the session (token, user ID, expiry). For a household server it is namespaced: see serverNamespace. */
export const SESSION_KEY = 'synclife.session.v1';

/**
 * ui-008: one namespace per household server, so credentials and caches are never
 * shared between servers (ISS-052). The first 128 bits of
 * SHA-256("synclife-server:" + normalised base URL), hex. This is the derivation
 * Stream A used in sprint 3, so data it stored is found unchanged.
 */
export function serverNamespace(normalisedBaseUrl: string): string {
  return sha256Hex(`synclife-server:${normalisedBaseUrl}`).slice(0, 32);
}

/** A secure-storage key inside a server's namespace (`key:<namespace>`; within the platform key pattern). */
export const namespacedKey = (key: string, namespace: string): string => `${key}:${namespace}`;

/** The default IndexedDB database of a server's cache and queue. */
export const cacheDatabaseName = (namespace: string): string => `synclife-sync-${namespace}`;

/** Sprint 3 UI normalisation (it kept one trailing slash fewer), used only to find data stored under it. */
function legacyUiNormalisation(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl.trim());
    url.hash = '';
    url.search = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return null;
  }
}

export interface Connection {
  auth: AuthAdapter;
  pairing: PairingAdapter;
  /** RepositoryAdapterV2 with the client's extras (start, sync, whenIdle, ...). */
  repository: SyncClient;
  /** JSON export of the household and restore of the caller's writable calendars (contract v0.3 BackupAdapter). */
  backup: BackupAdapter;
  /** Stops the realtime stream, timers and listeners. The cache and token stay. */
  close(): void;
}

export interface RemoteConnectionOptions {
  baseUrl: string;
  secureStorage: SecureStorage;
  fetch?: typeof fetch;
  now?: () => Date;
  /** Cache and queue store. Default: IndexedDB where available, else memory (not durable). */
  store?: KeyValueStore;
  /** Background retry/poll interval while signed in. Default 60 s; 0 disables. */
  syncIntervalMs?: number;
  /** See createHttpTransport. */
  allowInsecureHttp?: boolean;
  /** Stream reconnect backoff (tests). */
  streamRetryMs?: { min: number; max: number };
  /** Connectivity probe backoff while offline (tests). */
  probeMs?: { min: number; max: number };
}

interface StoredSession {
  token: string;
  userId: UserId;
  expiresAt: string;
}

function parseStoredSession(raw: string | null): StoredSession | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    if (isPlainObject(v) && typeof v.token === 'string' && v.token.length >= 8 && v.token.length <= 200 && isUuid(v.userId) && typeof v.expiresAt === 'string') {
      return { token: v.token, userId: v.userId, expiresAt: v.expiresAt };
    }
  } catch {
    // unreadable: treat as signed out
  }
  return null;
}

function toAccountInfo(value: unknown): AccountInfo | null {
  if (!isPlainObject(value) || !isUuid(value.userId) || typeof value.displayName !== 'string' || typeof value.initials !== 'string') return null;
  const householdId = value.householdId === null || isUuid(value.householdId) ? (value.householdId as string | null) : undefined;
  const partnerName = value.partnerName === null || typeof value.partnerName === 'string' ? (value.partnerName as string | null) : undefined;
  if (householdId === undefined || partnerName === undefined) return null;
  return { userId: value.userId, displayName: value.displayName, initials: value.initials, householdId, partnerName };
}

function toGrant(value: unknown): { token: string; session: AuthSession } | null {
  if (!isPlainObject(value) || typeof value.token !== 'string' || !isPlainObject(value.session)) return null;
  const s = value.session;
  if (!isUuid(s.userId) || typeof s.expiresAt !== 'string' || Number.isNaN(Date.parse(s.expiresAt))) return null;
  return { token: value.token, session: { userId: s.userId, expiresAt: s.expiresAt } };
}

const unreadable = (): Result<never> => err('unknown', 'The server sent data this app cannot read');

interface ConnectionParts {
  transport: SyncTransport;
  secureStorage: SecureStorage;
  /** Secure-storage key of this connection's session. */
  sessionKey: string;
  /** Settles once stored data from an older layout has been moved (read nothing before). */
  migrated?: Promise<void>;
  store: KeyValueStore;
  now: () => Date;
  stream: EventStream | null;
  syncIntervalMs: number;
  onClose?: () => void;
}

function createConnection(parts: ConnectionParts): Connection {
  const { transport, secureStorage, store, stream } = parts;
  let closed = false;
  const repository = createSyncClient({ transport, store, clock: () => parts.now().toISOString() });

  const readSession = async (): Promise<StoredSession | null> => {
    await parts.migrated;
    return parseStoredSession(await secureStorage.get(parts.sessionKey));
  };

  const startBackground = () => {
    if (closed) return;
    stream?.start();
    void repository.start().catch(() => undefined);
  };

  async function establish(grant: { token: string; session: AuthSession }): Promise<Result<AuthSession>> {
    const stored: StoredSession = { token: grant.token, userId: grant.session.userId, expiresAt: grant.session.expiresAt };
    await secureStorage.set(parts.sessionKey, JSON.stringify(stored));
    startBackground();
    return ok(clone(grant.session));
  }

  // Background retry / poll: covers server errors, rate limits and a blocked stream.
  let interval: ReturnType<typeof setInterval> | null = null;
  if (parts.syncIntervalMs > 0) {
    interval = setInterval(() => {
      void (async () => {
        if (closed || !transport.isOnline() || !(await readSession())) return;
        const state = repository.getSyncState();
        if (state.authProblem === 'membership_revoked') return;
        if (!stream?.connected || state.pendingOperations > 0) await repository.sync().catch(() => undefined);
        if (stream && !stream.running && state.authProblem === undefined) stream.start();
      })();
    }, parts.syncIntervalMs);
    (interval as { unref?: () => void }).unref?.();
  }

  // Resume on creation when a session is already stored.
  void readSession().then((s) => {
    if (s) startBackground();
  });

  const auth: AuthAdapter = {
    async signUp(input) {
      if (!isPlainObject(input) || typeof input.password !== 'string' || [...input.password.normalize('NFC')].length < PASSWORD_MIN_LENGTH) {
        return err('invalid', `Use at least ${PASSWORD_MIN_LENGTH} characters for the password`, { issues: [{ path: 'password', message: `At least ${PASSWORD_MIN_LENGTH} characters` }] });
      }
      const r = await transport.call('signUp', { email: input.email, password: input.password, displayName: input.displayName });
      if (!r.ok) return r;
      const grant = toGrant(r.value);
      return grant ? establish(grant) : unreadable();
    },
    async signIn(input) {
      if (!isPlainObject(input)) return err('invalid', 'E-mail and password are required');
      const r = await transport.call('signIn', { email: input.email, password: input.password });
      if (!r.ok) return r;
      const grant = toGrant(r.value);
      return grant ? establish(grant) : unreadable();
    },
    async signOut() {
      stream?.stop();
      // Revoke on the server when reachable (the client sends the token), then wipe the token, cache and queue.
      await repository.signOut();
      await secureStorage.delete(parts.sessionKey);
      return ok(null);
    },
    async currentAccount() {
      if (!(await readSession())) return ok(null);
      const r = await transport.call('getAccount');
      if (!r.ok) {
        if (r.error.code === 'unauthorized' && r.error.reason === 'invalid_token') {
          // Expired or revoked: forget the token, keep queued work for the next sign-in of the same account.
          stream?.stop();
          await secureStorage.delete(parts.sessionKey);
          return ok(null);
        }
        return r;
      }
      const info = toAccountInfo(r.value);
      return info ? ok(info) : unreadable();
    },
  };

  const calendarInput = (value: unknown) => (isPlainObject(value) ? { name: value.name as string, color: value.color as string } : (value as { name: string; color: string }));

  const pairing: PairingAdapter = {
    async createHousehold(input) {
      const r = await transport.call('createHousehold', { name: input.name, workCalendar: calendarInput(input.workCalendar) });
      if (!r.ok) return r;
      const info = toAccountInfo(r.value);
      if (!info) return unreadable();
      stream?.start();
      return ok(info);
    },
    async createInvite(input) {
      const r = await transport.call('createInvite', input?.ttlMinutes === undefined ? {} : { ttlMinutes: input.ttlMinutes });
      if (!r.ok) return r;
      const v = r.value;
      if (!isPlainObject(v) || typeof v.code !== 'string' || typeof v.expiresAt !== 'string') return unreadable();
      return ok({ code: v.code, expiresAt: v.expiresAt });
    },
    async acceptInvite(input) {
      const r = await transport.call('acceptInvite', { code: input.code, workCalendar: calendarInput(input.workCalendar) });
      if (!r.ok) return r;
      const s = r.value as Session;
      if (!isPlainObject(s) || !isUuid(s.userId) || !isUuid(s.householdId) || !Array.isArray(s.members) || s.members.length !== 2) return unreadable();
      startBackground();
      return ok(clone(s));
    },
    async revokeInvite(code) {
      const r = await transport.call('revokeInvite', { code });
      return r.ok ? ok(null) : r;
    },
    async leaveHousehold() {
      const r = await transport.call('leaveHousehold');
      if (!r.ok) return r;
      stream?.stop();
      await repository.clear();
      return ok(null);
    },
    async removePartner() {
      const r = await transport.call('removePartner');
      return r.ok ? ok(null) : r;
    },
  };

  const backup: Connection['backup'] = {
    async exportHousehold() {
      const r = await transport.call('exportHousehold');
      if (!r.ok) return r;
      const v = r.value;
      if (!isPlainObject(v) || v.format !== 'synclife.household-backup' || !Array.isArray(v.events) || !Array.isArray(v.calendars)) return unreadable();
      return ok(v as unknown as HouseholdBackup);
    },
    async restoreHousehold(data) {
      const r = await transport.call('restoreHousehold', data, { operationId: randomUuid() });
      if (!r.ok) return r;
      await repository.sync().catch(() => undefined);
      return ok(r.value as RestoreSummary);
    },
  };

  return {
    auth,
    pairing,
    repository,
    backup,
    close() {
      if (closed) return;
      closed = true;
      if (interval) clearInterval(interval);
      stream?.stop();
      repository.dispose();
      parts.onClose?.();
    },
  };
}

function defaultStore(namespace: string): KeyValueStore {
  return (globalThis as { indexedDB?: unknown }).indexedDB ? createIndexedDbKeyValueStore(cacheDatabaseName(namespace)) : createMemoryKeyValueStore();
}

/**
 * The agreed client factory for the self-hosted server (Stream A codes against this shape).
 * Nothing is sent until sign-in, or until a stored session is found in `secureStorage`.
 */
export function createRemoteConnection(options: RemoteConnectionOptions): Connection {
  const now = options.now ?? (() => new Date());
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  // ui-008: everything this connection keeps is inside the server's namespace.
  const namespace = serverNamespace(normaliseBaseUrl(options.baseUrl, options.allowInsecureHttp));
  const sessionKey = namespacedKey(SESSION_KEY, namespace);
  const migrated = migrateLegacySession(options.secureStorage, options.baseUrl, sessionKey);
  const getToken = async () => {
    await migrated;
    return parseStoredSession(await options.secureStorage.get(sessionKey))?.token ?? null;
  };
  const transport: HttpTransport = createHttpTransport({
    baseUrl: options.baseUrl,
    getToken,
    fetch: doFetch,
    ...(options.allowInsecureHttp !== undefined ? { allowInsecureHttp: options.allowInsecureHttp } : {}),
    ...(options.probeMs ? { probeMinMs: options.probeMs.min, probeMaxMs: options.probeMs.max } : {}),
  });
  let connection: Connection | null = null;
  const stream = createEventStream({
    baseUrl: transport.baseUrl,
    fetch: doFetch,
    getToken,
    isOnline: () => transport.isOnline(),
    onChange: () => {
      transport.notifyServerChange();
      // Waiting for the partner: the client has no session yet, so it ignores hints; pull explicitly.
      if (connection?.repository.getSyncState().authProblem === 'household_not_paired') void connection.repository.sync().catch(() => undefined);
    },
    onOpen: () => transport.notifyServerChange(),
    onAuthEnded: () => {
      // Let the repository learn why (expired token, removed from the household, not paired yet).
      void connection?.repository.sync().catch(() => undefined);
    },
    ...(options.streamRetryMs ? { minRetryMs: options.streamRetryMs.min, maxRetryMs: options.streamRetryMs.max } : {}),
  });
  connection = createConnection({
    transport,
    secureStorage: options.secureStorage,
    sessionKey,
    migrated,
    store: options.store ?? defaultStore(namespace),
    now,
    stream,
    syncIntervalMs: options.syncIntervalMs ?? 60_000,
    onClose: () => transport.close(),
  });
  return connection;
}

export interface LocalConnectionOptions {
  secureStorage: SecureStorage;
  store?: KeyValueStore;
  now?: () => Date;
}

/** Same Connection over the in-process backend (demo mode and tests). Realtime hints come from the backend directly. */
export function createLocalConnection(backend: MemoryBackend, options: LocalConnectionOptions): Connection & { transport: InProcessTransport } {
  const transport = createInProcessTransport(backend, { getToken: async () => parseStoredSession(await options.secureStorage.get(SESSION_KEY))?.token ?? null });
  const connection = createConnection({
    transport,
    secureStorage: options.secureStorage,
    sessionKey: SESSION_KEY,
    store: options.store ?? createMemoryKeyValueStore(),
    now: options.now ?? (() => new Date()),
    stream: null,
    syncIntervalMs: 0,
  });
  return { ...connection, transport };
}

/**
 * Moves a session stored by the sprint 3 UI under its own normalisation of the same
 * address to this connection's key (only differs for addresses ending in "//").
 * The un-namespaced sprint 2 key is never read: it could belong to any server (ISS-052).
 */
async function migrateLegacySession(secureStorage: SecureStorage, rawBaseUrl: string, sessionKey: string): Promise<void> {
  try {
    const legacy = legacyUiNormalisation(rawBaseUrl);
    if (legacy === null) return;
    const legacyKey = namespacedKey(SESSION_KEY, serverNamespace(legacy));
    if (legacyKey === sessionKey || (await secureStorage.get(sessionKey)) !== null) return;
    const value = await secureStorage.get(legacyKey);
    if (value === null) return;
    await secureStorage.set(sessionKey, value);
    await secureStorage.delete(legacyKey);
  } catch {
    // storage unavailable: nothing to move
  }
}

/** In-memory SecureStorage for tests and the web demo (the platform provides the real one). */
export function createMemorySecureStorage(): SecureStorage & { snapshot(): Record<string, string> } {
  const data = new Map<string, string>();
  return {
    get: async (k) => data.get(k) ?? null,
    set: async (k, v) => {
      data.set(k, v);
    },
    delete: async (k) => {
      data.delete(k);
    },
    clear: async () => {
      data.clear();
    },
    snapshot: () => Object.fromEntries(data),
  };
}

