// Persistent secure storage for the browser / PWA (ADR-020, ISS-058).
//
// Model: page script must never be able to take a long-lived secret away with it.
//   - A device key pair (ECDSA P-256) is generated with the PRIVATE KEY NON-EXTRACTABLE
//     and kept as a CryptoKey object in IndexedDB. Script can ask it to sign bytes
//     (DeviceKey.sign: the narrow API for Stream C's DPoP-style refresh proofs), but no
//     script, extension of the page or later XSS can export the key material.
//   - Values under keys that start with PERSIST_PREFIX ("persist:") are stored in the
//     same database, encrypted with AES-GCM under a second NON-EXTRACTABLE key, with the
//     key name as associated data. Nothing readable is written to disk.
//   - Every other key stays in memory only, exactly as before this sprint, so a bearer
//     token written by today's sync client is never persisted by accident. Persisting is
//     an explicit choice of the caller ("stay signed in", ADR-020), and what it persists
//     should be sender-constrained to the device key.
// Limits, stated honestly (protection = 'non-extractable-key', not 'os'/'hardware'):
//   script running in the page while it is open can USE the keys (decrypt a persisted
//   value, sign a proof); it cannot COPY them. The browser profile on disk holds the key
//   objects, protected only as well as the OS protects that profile.
// IndexedDB is per origin: another site, or this app on another origin, sees nothing.
import type { SecureStorage } from '@synclife/contracts';
import { PlatformError } from './errors';
import { assertSecureKey, assertSecureValue } from './validation';

/** How a SecureStorage protects what it persists (contract v0.3 `SecureStorage.protection`, ADR-020). */
export type SecureStorageProtection = NonNullable<SecureStorage['protection']>;
/** Every store in this package states its protection (the contract allows it to be absent). */
export type ProtectedSecureStorage = SecureStorage & { readonly protection: SecureStorageProtection };

/** Keys with this prefix survive a reload in the browser; all others are memory only. */
export const PERSIST_PREFIX = 'persist:';
export const WEB_SECURE_DB_NAME = 'synclife-secure';
const AES_KEY_ID = 'key:aes-gcm';
const DEVICE_KEY_ID = 'key:device-es256';
const RECORD_PREFIX = 'v:';
const RECORD_VERSION = 1;

/** Minimal key-value store of structured-clone values (IndexedDB in browsers, a Map in tests). */
export interface SecureKv {
  get(name: string): Promise<unknown>;
  put(name: string, value: unknown): Promise<void>;
  delete(name: string): Promise<void>;
  clear(): Promise<void>;
  keys(): Promise<string[]>;
}

/** The narrow signing API for sender-constrained sessions (Stream C, docs/sync/SESSIONS.md). */
export interface DeviceKey {
  readonly algorithm: 'ES256';
  /** Public key only (kty, crv, x, y). */
  publicJwk(): Promise<{ kty: 'EC'; crv: 'P-256'; x: string; y: string }>;
  /** RFC 7638 JWK thumbprint (SHA-256, base64url) of the public key. */
  thumbprint(): Promise<string>;
  /** ECDSA P-256 / SHA-256 signature, raw r||s (64 bytes), as JWS ES256 uses. */
  sign(bytes: Uint8Array): Promise<Uint8Array>;
  /** Forgets the key pair; the next use creates a new one (sign-out, revocation). */
  reset(): Promise<void>;
}

type Subtle = Pick<SubtleCrypto, 'generateKey' | 'encrypt' | 'decrypt' | 'sign' | 'exportKey' | 'digest'>;

export interface WebSecureStorageDeps {
  kv: SecureKv;
  subtle: Subtle;
  randomBytes(length: number): Uint8Array<ArrayBuffer>;
}

interface EncryptedRecord {
  v: number;
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function isCryptoKey(x: unknown, algorithm: string, type: 'secret' | 'private' | 'public'): x is CryptoKey {
  if (typeof x !== 'object' || x === null) return false;
  const k = x as CryptoKey;
  return k.type === type && (k.algorithm as { name?: string })?.name === algorithm && (type === 'public' || k.extractable === false);
}

function isRecord(x: unknown): x is EncryptedRecord {
  if (typeof x !== 'object' || x === null) return false;
  const r = x as Partial<EncryptedRecord>;
  return r.v === RECORD_VERSION && r.iv instanceof Uint8Array && r.iv.length === 12 && r.iv.buffer instanceof ArrayBuffer && r.data instanceof ArrayBuffer;
}

/** One-at-a-time creation of a key, so two tabs/calls never race to create two. */
function memo<T>(create: () => Promise<T>): { get(): Promise<T>; forget(): void } {
  let pending: Promise<T> | null = null;
  return {
    get: () =>
      (pending ??= create().catch((error: unknown) => {
        pending = null;
        throw error;
      })),
    forget: () => {
      pending = null;
    },
  };
}

const fail = (): never => {
  throw new PlatformError('storage_unavailable', 'Secure storage operation failed');
};

async function guarded<T>(op: () => Promise<T>): Promise<T> {
  try {
    return await op();
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    return fail();
  }
}

function aesKeyHolder(deps: WebSecureStorageDeps) {
  return memo(async () => {
    const existing = await deps.kv.get(AES_KEY_ID);
    if (isCryptoKey(existing, 'AES-GCM', 'secret')) return existing;
    const key = (await deps.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])) as CryptoKey;
    await deps.kv.put(AES_KEY_ID, key);
    return key;
  });
}

/** The browser's persistent SecureStorage (see the notes at the top of this file). `onClear` runs on sign-out wipes. */
export function createWebSecureStorage(deps: WebSecureStorageDeps, onClear: () => void = () => undefined): ProtectedSecureStorage {
  const memory = new Map<string, string>();
  const aes = aesKeyHolder(deps);
  const persisted = (key: string) => key.startsWith(PERSIST_PREFIX);

  return {
    protection: 'non-extractable-key',
    async get(key) {
      assertSecureKey(key);
      if (!persisted(key)) return memory.get(key) ?? null;
      return guarded(async () => {
        const record = await deps.kv.get(RECORD_PREFIX + key);
        if (record === undefined || record === null) return null;
        if (!isRecord(record)) {
          await deps.kv.delete(RECORD_PREFIX + key);
          return null;
        }
        try {
          const plain = await deps.subtle.decrypt({ name: 'AES-GCM', iv: record.iv, additionalData: encoder.encode(key) }, await aes.get(), record.data);
          return decoder.decode(plain);
        } catch {
          // Tampered, moved to another key name, or written under a key that no longer
          // exists (cleared elsewhere): never returned, removed.
          await deps.kv.delete(RECORD_PREFIX + key);
          return null;
        }
      });
    },
    async set(key, value) {
      assertSecureKey(key);
      assertSecureValue(value);
      if (!persisted(key)) {
        memory.set(key, value);
        return;
      }
      await guarded(async () => {
        const iv = deps.randomBytes(12);
        const data = await deps.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(key) }, await aes.get(), encoder.encode(value));
        await deps.kv.put(RECORD_PREFIX + key, { v: RECORD_VERSION, iv, data } satisfies EncryptedRecord);
      });
    },
    async delete(key) {
      assertSecureKey(key);
      if (!persisted(key)) {
        memory.delete(key);
        return;
      }
      await guarded(() => deps.kv.delete(RECORD_PREFIX + key));
    },
    async clear() {
      // Sign-out wipe: memory, every persisted record, the encryption key and the device key.
      memory.clear();
      aes.forget();
      onClear();
      await guarded(() => deps.kv.clear());
    },
  };
}

const base64url = (bytes: Uint8Array) => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** ES256 device key whose private half can sign but never be exported. */
export function createWebDeviceKey(deps: Pick<WebSecureStorageDeps, 'kv' | 'subtle'>): DeviceKey & { forget(): void } {
  const pair = memo(async (): Promise<CryptoKeyPair> => {
    const existing = (await deps.kv.get(DEVICE_KEY_ID)) as Partial<CryptoKeyPair> | undefined;
    if (existing && isCryptoKey(existing.privateKey, 'ECDSA', 'private') && isCryptoKey(existing.publicKey, 'ECDSA', 'public')) return existing as CryptoKeyPair;
    const created = (await deps.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])) as CryptoKeyPair;
    if (created.privateKey.extractable) throw new PlatformError('storage_unavailable', 'Device key could not be protected');
    await deps.kv.put(DEVICE_KEY_ID, created);
    return created;
  });
  const publicJwk = async () => {
    const jwk = await deps.subtle.exportKey('jwk', (await pair.get()).publicKey);
    if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string') return fail();
    return { kty: 'EC' as const, crv: 'P-256' as const, x: jwk.x, y: jwk.y };
  };
  return Object.freeze({
    algorithm: 'ES256' as const,
    publicJwk: () => guarded(publicJwk),
    thumbprint: () =>
      guarded(async () => {
        const { crv, kty, x, y } = await publicJwk();
        // RFC 7638: required members in lexicographic order, no whitespace.
        const canonical = `{"crv":"${crv}","kty":"${kty}","x":"${x}","y":"${y}"}`;
        return base64url(new Uint8Array(await deps.subtle.digest('SHA-256', encoder.encode(canonical))));
      }),
    sign: (bytes: Uint8Array) =>
      guarded(async () => {
        if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > 64 * 1024) throw new PlatformError('invalid_argument', 'Invalid data to sign');
        return new Uint8Array(await deps.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, (await pair.get()).privateKey, new Uint8Array(bytes)));
      }),
    reset: () =>
      guarded(async () => {
        pair.forget();
        await deps.kv.delete(DEVICE_KEY_ID);
      }),
    /** Drops the cached pair after the store was wiped elsewhere (SecureStorage.clear). */
    forget: () => pair.forget(),
  });
}

/** The browser's secure state: persistent SecureStorage and the device key, wiped together on clear(). */
export function createWebSecurity(deps: WebSecureStorageDeps): { secureStorage: ProtectedSecureStorage; deviceKey: DeviceKey } {
  const device = createWebDeviceKey(deps);
  const secureStorage = createWebSecureStorage(deps, () => device.forget());
  const deviceKey: DeviceKey = Object.freeze({
    algorithm: device.algorithm,
    publicJwk: () => device.publicJwk(),
    thumbprint: () => device.thumbprint(),
    sign: (bytes: Uint8Array) => device.sign(bytes),
    reset: () => device.reset(),
  });
  return { secureStorage, deviceKey };
}

/** An in-memory SecureKv (structured values kept as objects). Tests and non-browser runtimes. */
export function createMemoryKv(): SecureKv {
  const map = new Map<string, unknown>();
  return {
    get: async (name) => map.get(name),
    put: async (name, value) => void map.set(name, value),
    delete: async (name) => void map.delete(name),
    clear: async () => map.clear(),
    keys: async () => [...map.keys()],
  };
}

interface IdbRequestLike<T> {
  result: T;
  error: unknown;
  onsuccess: ((this: unknown, ev: unknown) => unknown) | null;
  onerror: ((this: unknown, ev: unknown) => unknown) | null;
}
interface IdbFactoryLike {
  open(name: string, version?: number): IdbRequestLike<IDBDatabase> & { onupgradeneeded: ((this: unknown, ev: unknown) => unknown) | null; onblocked: ((this: unknown, ev: unknown) => unknown) | null };
}

const STORE = 'kv';

/** IndexedDB-backed SecureKv: one database, one object store, opened on first use. */
export function createIndexedDbKv(factory: IdbFactoryLike, name: string = WEB_SECURE_DB_NAME): SecureKv {
  let db: Promise<IDBDatabase> | null = null;
  const open = () =>
    (db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(name, 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(STORE)) database.createObjectStore(STORE);
      };
      request.onsuccess = () => {
        const database = request.result;
        // Another tab deleting or upgrading the database: let it, reopen next time.
        database.onversionchange = () => {
          database.close();
          db = null;
        };
        resolve(database);
      };
      request.onerror = () => {
        db = null;
        reject(request.error);
      };
      request.onblocked = () => {
        db = null;
        reject(new Error('blocked'));
      };
    }));
  const run = async <T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const database = await open();
    return new Promise<T>((resolve, reject) => {
      const tx = database.transaction(STORE, mode);
      const request = op(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  };
  return {
    get: (key) => run('readonly', (s) => s.get(key)),
    put: async (key, value) => void (await run('readwrite', (s) => s.put(value, key))),
    delete: async (key) => void (await run('readwrite', (s) => s.delete(key))),
    clear: async () => void (await run('readwrite', (s) => s.clear())),
    keys: async () => (await run('readonly', (s) => s.getAllKeys())).map(String),
  };
}

/** The real browser dependencies, or null where IndexedDB, WebCrypto or a secure context is missing. */
export function browserSecureStorageDeps(globalObject: object = globalThis): WebSecureStorageDeps | null {
  const g = globalObject as { indexedDB?: IdbFactoryLike; crypto?: Crypto; isSecureContext?: boolean };
  if (!g.indexedDB || !g.crypto?.subtle || typeof g.crypto.getRandomValues !== 'function' || g.isSecureContext !== true) return null;
  const crypto = g.crypto;
  return {
    kv: createIndexedDbKv(g.indexedDB),
    subtle: crypto.subtle,
    randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
  };
}
