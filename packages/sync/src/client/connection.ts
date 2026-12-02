// A signed-in connection to a sync backend: AuthAdapter + PairingAdapter +
// RepositoryAdapterV2 + BackupAdapter sharing one transport, one cache and one session.
//   createRemoteConnection  -> the self-hosted server over HTTP + Server-Sent Events
//   createLocalConnection   -> the in-process backend (demo, tests), same behaviour
// Tokens live only in the platform's SecureStorage (never in the cache, localStorage or
// a URL) and never cross the Auth/Pairing interfaces. Persistent sign-in (ADR-020):
// short access tokens renewed with a rotating refresh token and a device-key proof
// (session-manager.ts); "stay signed in" only where storage is durable.
import { CONTRACT_VERSION, PASSWORD_MIN_LENGTH, err, ok } from '@synclife/contracts';
import type {
  AccountInfo,
  AuthAdapter,
  BackupAdapter,
  AuthSession,
  PairingAdapter,
  Result,
  SecureStorage,
  Session,
} from '@synclife/contracts';
import type { HouseholdBackup, MemoryBackend, RestoreSummary } from '../backend/types';
import { REFRESH_PATH } from '../core/core';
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
import { PERSIST_PREFIX, createIndexedDbDeviceKeyStore, createMemoryDeviceKeyStore, createSessionManager, parseStoredSession, resumeWith, toGrant } from './session-manager';
import type { DeviceKeyStore, SessionManager } from './session-manager';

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

/** SecureStorage key prefix of the device-key record (namespaced per server like the session). */
export const DEVICE_KEY_ID = 'synclife.device-key.v1';

export interface RemoteConnectionOptions {
  baseUrl: string;
  /** Its `protection` decides whether "stay signed in" can be honoured (not when 'memory' or absent). */
  secureStorage: SecureStorage;
  /** ADR-020: where a persistent session's device key is kept. Default: IndexedDB where available, else memory (then nothing persists). */
  deviceKeys?: DeviceKeyStore;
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
  /**
   * v0.3: told once, after sign-in or resume, when the server's contract has a different MAJOR
   * version from this client's (CONTRACT_VERSION). Default: console.warn. A server that does not
   * report one (before v0.3) is not reported.
   */
  onContractMismatch?: (info: { server: string; client: string }) => void;
}

/** Major component of a semantic version, or null. */
export const majorOf = (version: string): number | null => {
  const m = /^(\d+)\.\d+\.\d+/.exec(version);
  return m ? Number(m[1]) : null;
};

function toAccountInfo(value: unknown): AccountInfo | null {
  if (!isPlainObject(value) || !isUuid(value.userId) || typeof value.displayName !== 'string' || typeof value.initials !== 'string') return null;
  const householdId = value.householdId === null || isUuid(value.householdId) ? (value.householdId as string | null) : undefined;
  const partnerName = value.partnerName === null || typeof value.partnerName === 'string' ? (value.partnerName as string | null) : undefined;
  if (householdId === undefined || partnerName === undefined) return null;
  return { userId: value.userId, displayName: value.displayName, initials: value.initials, householdId, partnerName };
}

const unreadable = (): Result<never> => err('unknown', 'The server sent data this app cannot read');

interface ConnectionParts {
  /** Renewing transport (session manager wrapped around the raw one). */
  transport: SyncTransport;
  sessions: SessionManager;
  store: KeyValueStore;
  now: () => Date;
  stream: EventStream | null;
  syncIntervalMs: number;
  onClose?: () => void;
  /** Runs once, the first time background sync starts (signed in). */
  onFirstStart?: () => void;
}

function createConnection(parts: ConnectionParts): Connection {
  const { transport, sessions, store, stream } = parts;
  let closed = false;
  const repository = createSyncClient({ transport, store, clock: () => parts.now().toISOString() });

  const readSession = () => sessions.read();

  let started = false;
  const startBackground = () => {
    if (closed) return;
    if (!started) {
      started = true;
      parts.onFirstStart?.();
    }
    stream?.start();
    void repository.start().catch(() => undefined);
  };

  /** Signs in or up with a fresh device key; stores the grant (persistent only where it can be). */
  async function signInWith(method: 'signIn' | 'signUp', body: Record<string, unknown>, persist: boolean): Promise<Result<AuthSession>> {
    const key = await sessions.newDeviceKey();
    const keep = persist && key !== null && sessions.canPersist();
    const r = await transport.call(method, { ...(body as { email: string; password: string; displayName: string }), persist: keep, ...(key ? { deviceKey: key.jwk } : {}) });
    if (!r.ok) return r;
    const grant = toGrant(r.value);
    if (!grant) return unreadable();
    const session = await sessions.establish(grant, key, keep);
    startBackground();
    return ok(session);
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

  // Resume on creation when a session of this app run or a persistent one is stored.
  void readSession().then((s) => {
    if (s) startBackground();
  });

  const auth: AuthAdapter = {
    async signUp(input) {
      if (!isPlainObject(input) || typeof input.password !== 'string' || [...input.password.normalize('NFC')].length < PASSWORD_MIN_LENGTH) {
        return err('invalid', `Use at least ${PASSWORD_MIN_LENGTH} characters for the password`, { issues: [{ path: 'password', message: `At least ${PASSWORD_MIN_LENGTH} characters` }] });
      }
      return signInWith('signUp', { email: input.email, password: input.password, displayName: input.displayName }, input.persist === true);
    },
    async signIn(input) {
      if (!isPlainObject(input)) return err('invalid', 'E-mail and password are required');
      return signInWith('signIn', { email: input.email, password: input.password }, input.persist === true);
    },
    async resumeSession() {
      // ADR-020: at start-up. null when there is nothing to resume; offline keeps the saved sign-in.
      const r = await resumeWith(sessions, () => transport.isOnline());
      if (r.ok && r.value) startBackground();
      return r;
    },
    async signOut() {
      stream?.stop();
      // Ends this device's session family on the server when reachable (the refresh token identifies it
      // even after the access token expired), then wipes tokens, device key, cache and queue.
      const refreshToken = await sessions.refreshTokenForSignOut();
      if (transport.isOnline() && (await readSession())) await transport.call('signOut', refreshToken ? { refreshToken } : {}).catch(() => undefined);
      await repository.clear();
      await sessions.forget();
      return ok(null);
    },
    async currentAccount() {
      if (!(await readSession())) return ok(null);
      const r = await transport.call('getAccount');
      if (!r.ok) {
        if (r.error.code === 'unauthorized' && (r.error.reason === 'invalid_token' || r.error.reason === 'session_expired')) {
          // Expired or revoked (renewal already tried): forget the credentials, keep queued work for the next sign-in.
          stream?.stop();
          await sessions.forget();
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
      // ADR-020: leaving ends every session of the leaver on the server; wipe this device's credentials too.
      await sessions.forget();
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

function defaultDeviceKeys(namespace: string): DeviceKeyStore {
  return (globalThis as { indexedDB?: unknown }).indexedDB ? createIndexedDbDeviceKeyStore(`synclife-keys-${namespace}`) : createMemoryDeviceKeyStore();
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
  let sessions: SessionManager | null = null;
  const getToken = async () => (await sessions!.read())?.token ?? null;
  const transport: HttpTransport = createHttpTransport({
    baseUrl: options.baseUrl,
    getToken,
    fetch: doFetch,
    ...(options.allowInsecureHttp !== undefined ? { allowInsecureHttp: options.allowInsecureHttp } : {}),
    ...(options.probeMs ? { probeMinMs: options.probeMs.min, probeMaxMs: options.probeMs.max } : {}),
  });
  sessions = createSessionManager({
    transport,
    secureStorage: options.secureStorage,
    sessionKey,
    migrated: migrated.then(() => discardStaleSession(options.secureStorage, sessionKey)),
    deviceKeys: options.deviceKeys ?? defaultDeviceKeys(namespace),
    deviceKeyId: namespacedKey(DEVICE_KEY_ID, namespace),
    refreshUrl: `${transport.baseUrl}${REFRESH_PATH}`,
    now,
  });
  const manager = sessions;
  let connection: Connection | null = null;
  const stream = createEventStream({
    baseUrl: transport.baseUrl,
    fetch: doFetch,
    getToken: () => manager.freshToken(),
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
    transport: manager.wrap(transport),
    sessions: manager,
    store: options.store ?? defaultStore(namespace),
    now,
    stream,
    syncIntervalMs: options.syncIntervalMs ?? 60_000,
    onClose: () => transport.close(),
    onFirstStart: () => {
      void transport.health().then((info) => {
        if (!info?.contractVersion) return;
        const server = majorOf(info.contractVersion);
        if (server !== null && server !== majorOf(CONTRACT_VERSION)) {
          (options.onContractMismatch ?? ((i) => console.warn(`SYNC LIFE: the server speaks contract ${i.server}; this app speaks ${i.client}. Update the app or the server.`)))({
            server: info.contractVersion,
            client: CONTRACT_VERSION,
          });
        }
      });
    },
  });
  return connection;
}

export interface LocalConnectionOptions {
  secureStorage: SecureStorage;
  deviceKeys?: DeviceKeyStore;
  store?: KeyValueStore;
  now?: () => Date;
}

/** Same Connection over the in-process backend (demo mode and tests). Realtime hints come from the backend directly. */
export function createLocalConnection(backend: MemoryBackend, options: LocalConnectionOptions): Connection & { transport: InProcessTransport } {
  let sessions: SessionManager | null = null;
  const transport = createInProcessTransport(backend, { getToken: async () => (await sessions!.read())?.token ?? null });
  sessions = createSessionManager({
    transport,
    secureStorage: options.secureStorage,
    sessionKey: SESSION_KEY,
    migrated: discardStaleSession(options.secureStorage, SESSION_KEY),
    deviceKeys: options.deviceKeys ?? createMemoryDeviceKeyStore(),
    deviceKeyId: DEVICE_KEY_ID,
    refreshUrl: `inprocess://synclife${REFRESH_PATH}`,
    now: options.now ?? (() => new Date()),
  });
  const connection = createConnection({
    transport: sessions.wrap(transport),
    sessions,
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

/**
 * At start: a stored session that is not persistent belongs to an earlier app run (its
 * refresh credentials were in memory only), so it is discarded: without "stay signed in"
 * a restart means signing in again (ADR-020). Sprint 3 tokens are discarded the same way.
 */
async function discardStaleSession(secureStorage: SecureStorage, sessionKey: string): Promise<void> {
  try {
    for (const key of [sessionKey, `${PERSIST_PREFIX}${sessionKey}`]) {
      const s = parseStoredSession(await secureStorage.get(key));
      if (s && !s.persistent) await secureStorage.delete(key);
    }
  } catch {
    // unreadable storage: nothing to discard
  }
}

/** In-memory SecureStorage for tests and the web demo (the platform provides the real one). `protection` simulates a platform's. */
export function createMemorySecureStorage(options: { protection?: SecureStorage['protection'] } = {}): SecureStorage & { snapshot(): Record<string, string> } {
  const data = new Map<string, string>();
  return {
    ...(options.protection ? { protection: options.protection } : {}),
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

