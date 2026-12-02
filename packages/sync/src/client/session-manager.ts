// Client half of persistent sign-in (ADR-020; protocol in docs/sync/SESSIONS.md).
//  - A fresh device key (ECDSA P-256, private key NON-EXTRACTABLE) per sign-in; its public
//    JWK goes with the sign-in so the server binds the session family to it.
//  - Access token and session facts in SecureStorage (namespaced per server). The refresh
//    token is stored there only for a persistent session; otherwise it stays in memory.
//    The device key of a persistent session lives in a DeviceKeyStore (IndexedDB in browsers,
//    structured-clone of the CryptoKey: script can use it but never read it out).
//  - Renewal is single-flight per connection and, where Web Locks exist, across tabs; a
//    server "refresh_rotated" answer (another tab won the race) means re-reading storage.
//  - Every refresh carries a proof signed with the device key, timed by the server's
//    clock as estimated at sign-in (offset corrected once on 'proof_stale').
import { err, ok } from '@synclife/contracts';
import type { AuthSession, ContractError, Result, SecureStorage, UserId } from '@synclife/contracts';
import { createRefreshProof, parsePublicJwk, sha256Base64Url } from '../core/sessions';
import type { PublicJwk } from '../core/sessions';
import { isPlainObject, isUuid, randomUuid } from '../util';
import type { SyncTransport, TransportMethod } from './transport';
import { UNAUTHENTICATED_METHODS } from './transport';

/** Where a persistent session's device key is kept. The private key is a non-extractable CryptoKey. */
export interface DeviceKeyStore {
  /** True when keys survive an app restart (only then is "stay signed in" honoured). */
  readonly persistent: boolean;
  load(id: string): Promise<CryptoKeyPair | null>;
  save(id: string, keys: CryptoKeyPair): Promise<void>;
  delete(id: string): Promise<void>;
}

/** Keys in memory. `persistent: true` only to simulate a durable store in tests (share the object between connections). */
export function createMemoryDeviceKeyStore(options: { persistent?: boolean } = {}): DeviceKeyStore {
  const keys = new Map<string, CryptoKeyPair>();
  return {
    persistent: options.persistent ?? false,
    load: async (id) => keys.get(id) ?? null,
    save: async (id, pair) => {
      keys.set(id, pair);
    },
    delete: async (id) => {
      keys.delete(id);
    },
  };
}

/** Device keys in IndexedDB (browsers, WebViews). CryptoKeys are stored by structured clone and stay non-extractable. */
export function createIndexedDbDeviceKeyStore(databaseName = 'synclife-device-keys'): DeviceKeyStore {
  const idb = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  if (!idb) throw new Error('IndexedDB is not available here');
  let db: Promise<IDBDatabase> | null = null;
  const open = (): Promise<IDBDatabase> =>
    (db ??= new Promise((resolve, reject) => {
      const req = idb.open(databaseName, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('keys')) req.result.createObjectStore('keys');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    }));
  const run = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const database = await open();
    return new Promise<T>((resolve, reject) => {
      const tx = database.transaction('keys', mode);
      const req = fn(tx.objectStore('keys'));
      let value: T;
      req.onsuccess = () => {
        value = req.result;
      };
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB request failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  };
  return {
    persistent: true,
    async load(id) {
      const v = (await run('readonly', (s) => s.get(id) as IDBRequest<unknown>)) as { privateKey?: unknown; publicKey?: unknown } | undefined;
      return v && v.privateKey && v.publicKey ? (v as CryptoKeyPair) : null;
    },
    async save(id, keys) {
      await run('readwrite', (s) => s.put({ privateKey: keys.privateKey, publicKey: keys.publicKey }, id));
    },
    async delete(id) {
      await run('readwrite', (s) => s.delete(id));
    },
  };
}

/** What is kept in SecureStorage for one server. */
export interface StoredSession {
  token: string;
  userId: UserId;
  expiresAt: string;
  persistent?: boolean;
  renewableUntil?: string;
  /** Only for a persistent session. */
  refreshToken?: string;
  /** Server clock minus device clock at the last grant. */
  clockOffsetMs?: number;
}

export function parseStoredSession(raw: string | null): StoredSession | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    if (!isPlainObject(v) || typeof v.token !== 'string' || v.token.length < 8 || v.token.length > 200 || !isUuid(v.userId) || typeof v.expiresAt !== 'string') return null;
    const s: StoredSession = { token: v.token, userId: v.userId, expiresAt: v.expiresAt };
    if (v.persistent === true) s.persistent = true;
    if (typeof v.renewableUntil === 'string' && !Number.isNaN(Date.parse(v.renewableUntil))) s.renewableUntil = v.renewableUntil;
    if (typeof v.refreshToken === 'string' && /^slr_[A-Za-z0-9_-]{43}$/.test(v.refreshToken)) s.refreshToken = v.refreshToken;
    if (typeof v.clockOffsetMs === 'number' && Number.isFinite(v.clockOffsetMs) && Math.abs(v.clockOffsetMs) < 365 * 86_400_000) s.clockOffsetMs = v.clockOffsetMs;
    return s;
  } catch {
    return null; // unreadable: treat as signed out
  }
}

export interface Grant {
  token: string;
  session: AuthSession;
  refresh?: { token: string; renewableUntil: string; persistent: boolean };
  serverTime?: string;
}

/** Reads a sign-in or refresh answer; null when it is not one. */
export function toGrant(value: unknown): Grant | null {
  if (!isPlainObject(value) || typeof value.token !== 'string' || !isPlainObject(value.session)) return null;
  const s = value.session;
  if (!isUuid(s.userId) || typeof s.expiresAt !== 'string' || Number.isNaN(Date.parse(s.expiresAt))) return null;
  const session: AuthSession = { userId: s.userId, expiresAt: s.expiresAt };
  if (typeof s.persistent === 'boolean') session.persistent = s.persistent;
  if (typeof s.renewableUntil === 'string' && !Number.isNaN(Date.parse(s.renewableUntil))) session.renewableUntil = s.renewableUntil;
  const grant: Grant = { token: value.token, session };
  if (isPlainObject(value.refresh)) {
    const r = value.refresh;
    if (typeof r.token !== 'string' || !/^slr_[A-Za-z0-9_-]{43}$/.test(r.token) || typeof r.renewableUntil !== 'string' || typeof r.persistent !== 'boolean') return null;
    grant.refresh = { token: r.token, renewableUntil: r.renewableUntil, persistent: r.persistent };
  }
  if (typeof value.serverTime === 'string' && !Number.isNaN(Date.parse(value.serverTime))) grant.serverTime = value.serverTime;
  return grant;
}

export type RenewOutcome = { outcome: 'renewed' } | { outcome: 'ended'; error: ContractError } | { outcome: 'transient'; error: ContractError };

export interface SessionManagerOptions {
  /** The transport WITHOUT renewal (the manager calls refreshSession on it). */
  transport: SyncTransport;
  secureStorage: SecureStorage;
  sessionKey: string;
  deviceKeys: DeviceKeyStore;
  deviceKeyId: string;
  /** The refresh endpoint's URL (bound into proofs). */
  refreshUrl: string;
  /** Device clock. */
  now: () => Date;
  /** Settles before the first read (namespace migration). */
  migrated?: Promise<void>;
  /** Renew when the access token has less than this left. Default 60 s. */
  renewBeforeMs?: number;
}

export interface SessionManager {
  read(): Promise<StoredSession | null>;
  /** Device key for a new sign-in (fresh; kept in memory until the grant arrives). Null without WebCrypto (insecure context): then no refresh. */
  newDeviceKey(): Promise<{ keys: CryptoKeyPair; jwk: PublicJwk } | null>;
  /** Whether "stay signed in" can be honoured here (durable secure storage and key store). */
  canPersist(): boolean;
  /** Stores a sign-in grant. Returns the AuthSession to hand to the UI. */
  establish(grant: Grant, key: { keys: CryptoKeyPair } | null, persistRequested: boolean): Promise<AuthSession>;
  /** Renews now (single-flight). */
  renew(): Promise<RenewOutcome>;
  /** True when the access token is near expiry and a renewal is possible. */
  shouldRenew(s: StoredSession): boolean;
  canRenew(s: StoredSession): boolean;
  /** The access token has not expired yet (by the server's clock as estimated, on the injected device clock). */
  accessValid(s: StoredSession): boolean;
  /** The refresh token to send with a sign-out (persistent or in memory), if any. */
  refreshTokenForSignOut(): Promise<string | null>;
  /** Forgets every credential (token, refresh token, device key). */
  forget(): Promise<void>;
  toAuthSession(s: StoredSession): AuthSession;
  /** A transport that renews before and once after an expired-token answer. */
  wrap(inner: SyncTransport): SyncTransport;
  /** Token getter for the realtime stream (renews first when due). */
  freshToken(): Promise<string | null>;
}

/** What the client is told when the session could not be renewed: revocation by a membership change, or "sign in again". */
const endedError = (e: ContractError): Result<never> =>
  e.reason === 'membership_revoked'
    ? err('unauthorized', e.message, { reason: 'membership_revoked', issues: [{ path: 'auth', message: 'membership_revoked' }] })
    : err('unauthorized', 'Sign in again', { reason: 'invalid_token', issues: [{ path: 'auth', message: 'invalid_token' }] });

/**
 * Stream E's PWA rule (packages/platform README, "SecureStorage contract for the sync session"):
 * in the browser only keys starting with this survive a reload (as AES-GCM ciphertext under a
 * non-extractable key); every other key stays in memory. Native stores keep every key. So a
 * persistent ("stay signed in") session is stored under `persist:<session key>`, and a session of
 * this app run only under the plain key.
 */
export const PERSIST_PREFIX = 'persist:';

const ENDED_REASONS = new Set(['session_expired', 'device_key_mismatch', 'proof_replayed', 'membership_revoked', 'invalid_token']);

export function createSessionManager(options: SessionManagerOptions): SessionManager {
  const { secureStorage, sessionKey, deviceKeys, deviceKeyId } = options;
  const renewBeforeMs = options.renewBeforeMs ?? 60_000;
  /** Non-persistent session: refresh token and key in memory only (this app run). */
  let memoryRefresh: string | null = null;
  let memoryKey: CryptoKeyPair | null = null;
  let renewing: Promise<RenewOutcome> | null = null;

  const persistKey = `${PERSIST_PREFIX}${sessionKey}`;
  /** The persistent record wins: it is written before the plain one is removed (and a sign-in removes both first). */
  const read = async (): Promise<StoredSession | null> => {
    await options.migrated;
    return parseStoredSession(await secureStorage.get(persistKey)) ?? parseStoredSession(await secureStorage.get(sessionKey));
  };
  const serverNow = (s: StoredSession | null) => options.now().getTime() + (s?.clockOffsetMs ?? 0);
  async function write(s: StoredSession): Promise<void> {
    await secureStorage.set(s.persistent ? persistKey : sessionKey, JSON.stringify(s));
    await secureStorage.delete(s.persistent ? sessionKey : persistKey);
  }
  const refreshTokenOf = (s: StoredSession) => s.refreshToken ?? (s.persistent ? null : memoryRefresh);

  const canRenew = (s: StoredSession): boolean => !!refreshTokenOf(s) && (!s.renewableUntil || Date.parse(s.renewableUntil) > serverNow(s));
  const shouldRenew = (s: StoredSession): boolean => canRenew(s) && Date.parse(s.expiresAt) - serverNow(s) < renewBeforeMs;

  async function forget(): Promise<void> {
    memoryRefresh = null;
    memoryKey = null;
    await secureStorage.delete(sessionKey).catch(() => undefined);
    await secureStorage.delete(persistKey).catch(() => undefined);
    await deviceKeys.delete(deviceKeyId).catch(() => undefined);
  }

  async function keyFor(s: StoredSession): Promise<{ keys: CryptoKeyPair; jwk: PublicJwk } | null> {
    const keys = s.persistent ? await deviceKeys.load(deviceKeyId).catch(() => null) : memoryKey;
    if (!keys) return null;
    const jwk = parsePublicJwk(await globalThis.crypto.subtle.exportKey('jwk', keys.publicKey));
    return jwk ? { keys, jwk } : null;
  }

  async function store(grant: Grant, previous: StoredSession | null, persistent: boolean): Promise<void> {
    const offset = grant.serverTime ? Date.parse(grant.serverTime) - options.now().getTime() : (previous?.clockOffsetMs ?? 0);
    const next: StoredSession = { token: grant.token, userId: grant.session.userId, expiresAt: grant.session.expiresAt, clockOffsetMs: offset };
    if (grant.refresh) {
      next.renewableUntil = grant.refresh.renewableUntil;
      if (persistent) {
        next.persistent = true;
        next.refreshToken = grant.refresh.token;
      } else {
        memoryRefresh = grant.refresh.token;
      }
    }
    await write(next);
  }

  async function renewOnce(): Promise<RenewOutcome> {
    const before = await read();
    if (!before) return { outcome: 'ended', error: { code: 'unauthorized', message: 'Sign in again', reason: 'invalid_token' } };
    // Another tab (or an earlier flight) may have renewed while we waited for the lock.
    if (Date.parse(before.expiresAt) - serverNow(before) >= renewBeforeMs) return { outcome: 'renewed' };
    const refreshToken = refreshTokenOf(before);
    const key = refreshToken ? await keyFor(before) : null;
    if (!refreshToken || !key || !canRenew(before)) {
      return { outcome: 'ended', error: { code: 'unauthorized', message: 'Sign in again', reason: 'session_expired' } };
    }
    let offset = before.clockOffsetMs ?? 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      const proof = await createRefreshProof(key.keys.privateKey, key.jwk, {
        jti: `${randomUuid()}${randomUuid()}`.replace(/-/g, ''),
        iat: Math.floor((options.now().getTime() + offset) / 1000),
        htm: 'POST',
        htu: options.refreshUrl,
        rth: await sha256Base64Url(refreshToken),
      });
      const r = await options.transport.call('refreshSession', { refreshToken, proof });
      if (r.ok) {
        const grant = toGrant(r.value);
        if (!grant) return { outcome: 'transient', error: { code: 'unknown', message: 'The server sent data this app cannot read' } };
        await store(grant, { ...before, clockOffsetMs: offset }, before.persistent === true);
        return { outcome: 'renewed' };
      }
      const e = r.error;
      if (e.reason === 'proof_stale' && attempt === 0) {
        const serverTime = isPlainObject(e.current) && typeof e.current.serverTime === 'string' ? Date.parse(e.current.serverTime) : Number.NaN;
        if (Number.isNaN(serverTime)) return { outcome: 'transient', error: e };
        offset = serverTime - options.now().getTime();
        continue;
      }
      if (e.reason === 'refresh_rotated') {
        // Another tab of this device renewed with the same token a moment ago: its result is in storage.
        await new Promise((r2) => setTimeout(r2, 50));
        const after = await read();
        if (after && after.token !== before.token) return { outcome: 'renewed' };
        return { outcome: 'transient', error: e };
      }
      if (e.code === 'offline' || e.code === 'unknown' || e.reason === 'rate_limited') return { outcome: 'transient', error: e };
      if (ENDED_REASONS.has(e.reason ?? '') || e.code === 'unauthorized' || e.code === 'invalid') {
        await forget();
        return { outcome: 'ended', error: e };
      }
      return { outcome: 'transient', error: e };
    }
    return { outcome: 'transient', error: { code: 'unknown', message: 'Could not renew the session' } };
  }

  /** Single flight in this context, and across tabs where Web Locks exist. */
  function renew(): Promise<RenewOutcome> {
    if (renewing) return renewing;
    const locks = (globalThis as { navigator?: { locks?: { request(name: string, cb: () => Promise<RenewOutcome>): Promise<RenewOutcome> } } }).navigator?.locks;
    const run = (async () => {
      try {
        return locks ? await locks.request(`synclife-renew:${sessionKey}`, renewOnce) : await renewOnce();
      } finally {
        renewing = null;
      }
    })();
    renewing = run;
    return run;
  }

  const isAuthenticated = (method: TransportMethod) => !UNAUTHENTICATED_METHODS.includes(method) && method !== 'signOut';

  return {
    read,
    canRenew,
    shouldRenew,
    accessValid: (s) => Date.parse(s.expiresAt) > serverNow(s),
    renew,
    forget,
    canPersist: () => (secureStorage.protection ?? 'memory') !== 'memory' && deviceKeys.persistent,
    async newDeviceKey() {
      const subtle = globalThis.crypto?.subtle;
      if (!subtle) return null;
      try {
        const keys = (await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])) as CryptoKeyPair;
        const jwk = parsePublicJwk(await subtle.exportKey('jwk', keys.publicKey));
        return jwk ? { keys, jwk } : null;
      } catch {
        return null;
      }
    },
    async establish(grant, key, persistRequested) {
      const persistent = key !== null && persistRequested && grant.refresh?.persistent === true && this.canPersist();
      await forget(); // a new sign-in replaces every credential of the previous one
      if (grant.refresh && key) {
        if (persistent) await deviceKeys.save(deviceKeyId, key.keys);
        else memoryKey = key.keys;
      }
      await store(grant, null, persistent);
      return this.toAuthSession((await read())!);
    },
    async refreshTokenForSignOut() {
      const s = await read();
      return s ? refreshTokenOf(s) : memoryRefresh;
    },
    toAuthSession(s) {
      const out: AuthSession = { userId: s.userId, expiresAt: s.expiresAt, persistent: s.persistent === true };
      if (s.renewableUntil) out.renewableUntil = s.renewableUntil;
      return out;
    },
    async freshToken() {
      const s = await read();
      if (s && shouldRenew(s)) await renew();
      return (await read())?.token ?? null;
    },
    wrap(inner) {
      return {
        ...inner,
        isOnline: () => inner.isOnline(),
        onConnectivityChange: (l) => inner.onConnectivityChange(l),
        onServerChange: (l) => inner.onServerChange(l),
        async call(method, ...args) {
          if (isAuthenticated(method)) {
            const s = await read();
            if (s && shouldRenew(s) && inner.isOnline()) {
              const o = await renew();
              // The session ended: report why (membership_revoked makes the client wipe its cache).
              if (o.outcome === 'ended') return endedError(o.error);
            }
          }
          const r = await inner.call(method, ...args);
          // Removed from the household, or left it: the server ended this person's session families
          // (ADR-020), so the stored credentials go now, not at the next renewal.
          if (!r.ok && isAuthenticated(method) && r.error.reason === 'membership_revoked') await forget();
          if (!r.ok && isAuthenticated(method) && r.error.code === 'unauthorized' && r.error.reason === 'invalid_token') {
            const s = await read();
            if (s && canRenew(s)) {
              const o = await renew();
              if (o.outcome === 'renewed') return inner.call(method, ...args);
              if (o.outcome === 'ended') return endedError(o.error);
            }
          }
          return r;
        },
      };
    },
  };
}

/** The contract's resumeSession over a session manager (ADR-020). */
export async function resumeWith(manager: SessionManager, isOnline: () => boolean): Promise<Result<AuthSession | null>> {
  const s = await manager.read();
  if (!s) return ok(null);
  if (!manager.shouldRenew(s) && manager.accessValid(s)) return ok(manager.toAuthSession(s));
  if (!manager.canRenew(s)) {
    await manager.forget();
    return ok(null);
  }
  if (!isOnline()) return err('offline', 'You are offline; the saved sign-in will be renewed when you reconnect', { reason: 'device_offline' });
  const o = await manager.renew();
  if (o.outcome === 'renewed') {
    const now = await manager.read();
    return now ? ok(manager.toAuthSession(now)) : ok(null);
  }
  if (o.outcome === 'transient') return { ok: false, error: o.error };
  return ok(null);
}
