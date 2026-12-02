// Browser persistent storage logic (ADR-020, ISS-058) with Node's real WebCrypto and an
// in-memory key-value store. IndexedDB, reloads and origin isolation are checked in real
// Chrome by web-secure-storage.browser.test.ts. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import {
  assertSecureKey,
  createMemoryKv,
  createWebDeviceKey,
  createWebPlatform,
  createWebSecureStorage,
  createWebSecurity,
  PERSIST_PREFIX,
  type SecureKv,
  type WebEnvironment,
} from '@synclife/platform';
import { checkSecureStorageConformance } from './secure-storage-conformance';

const subtle = webcrypto.subtle as unknown as SubtleCrypto;
const deps = (kv: SecureKv = createMemoryKv()) => ({ kv, subtle, randomBytes: (n: number) => webcrypto.getRandomValues(new Uint8Array(n)) });
const SECRET = 'synthetic-refresh-credential-not-real';

test('conformance (memory keys and persisted keys behave the same to callers)', async () => {
  await checkSecureStorageConformance(createWebSecureStorage(deps()), 'web (memory keys)');
  // The same suite over persisted keys: prefix every key.
  const storage = createWebSecureStorage(deps());
  // The caller's key is validated as given (a prefix must not turn "" into a valid key).
  const key = (k: string) => {
    assertSecureKey(k);
    return `${PERSIST_PREFIX}${k}`;
  };
  const prefixed = {
    get: async (k: string) => storage.get(key(k)),
    set: async (k: string, v: string) => storage.set(key(k), v),
    delete: async (k: string) => storage.delete(key(k)),
    clear: () => storage.clear(),
  };
  await checkSecureStorageConformance(prefixed, 'web (persisted keys)');
});

test('only "persist:" keys reach the store, as AES-GCM ciphertext bound to the key name; everything else stays in memory', async () => {
  const kv = createMemoryKv();
  const storage = createWebSecureStorage(deps(kv));
  assert.equal(storage.protection, 'non-extractable-key');
  await storage.set('sync.session', 'bearer-token-stays-in-memory');
  assert.deepEqual(await kv.keys(), [], 'nothing persisted for a non-persist key');
  await storage.set('persist:refresh', SECRET);
  const keys = (await kv.keys()).sort();
  assert.deepEqual(keys, ['key:aes-gcm', 'v:persist:refresh']);
  const record = (await kv.get('v:persist:refresh')) as { v: number; iv: Uint8Array; data: ArrayBuffer };
  assert.equal(record.iv.length, 12);
  assert.ok(!Buffer.from(record.data).toString('latin1').includes('synthetic'), 'ciphertext only');
  // A fresh instance over the same store (a reload) reads the value back; memory keys are gone.
  const reloaded = createWebSecureStorage(deps(kv));
  assert.equal(await reloaded.get('persist:refresh'), SECRET);
  assert.equal(await reloaded.get('sync.session'), null);
  // Moving the ciphertext to another key name fails authentication (associated data) and is dropped.
  await kv.put('v:persist:other', record);
  assert.equal(await reloaded.get('persist:other'), null);
  assert.equal(await kv.get('v:persist:other'), undefined);
  // Tampered ciphertext: never returned, removed.
  const tampered = new Uint8Array(record.data.slice(0));
  tampered[0] = tampered[0]! ^ 1;
  await kv.put('v:persist:refresh', { ...record, data: tampered.buffer });
  assert.equal(await reloaded.get('persist:refresh'), null);
  assert.equal(await kv.get('v:persist:refresh'), undefined);
  // Garbage records are dropped too.
  await kv.put('v:persist:junk', 'plain text');
  assert.equal(await reloaded.get('persist:junk'), null);
});

test('the AES key and the device private key cannot be exported', async () => {
  const kv = createMemoryKv();
  const { secureStorage, deviceKey } = createWebSecurity(deps(kv));
  await secureStorage.set('persist:x', 'y');
  await deviceKey.sign(new Uint8Array([1]));
  const aes = (await kv.get('key:aes-gcm')) as CryptoKey;
  const pair = (await kv.get('key:device-es256')) as CryptoKeyPair;
  assert.equal(aes.extractable, false);
  assert.equal(pair.privateKey.extractable, false);
  await assert.rejects(subtle.exportKey('raw', aes));
  await assert.rejects(subtle.exportKey('jwk', aes));
  await assert.rejects(subtle.exportKey('jwk', pair.privateKey));
  await assert.rejects(subtle.exportKey('pkcs8', pair.privateKey));
  assert.deepEqual(Object.keys(await deviceKey.publicJwk()).sort(), ['crv', 'kty', 'x', 'y'], 'only the public half leaves');
});

test('device key: ES256 signatures verify with the public JWK; RFC 7638 thumbprint; stable across reloads; reset makes a new key', async () => {
  const kv = createMemoryKv();
  const key = createWebDeviceKey(deps(kv));
  assert.equal(key.algorithm, 'ES256');
  const data = new TextEncoder().encode('synthetic DPoP-style proof input');
  const signature = await key.sign(data);
  assert.equal(signature.length, 64, 'raw r||s as JWS ES256 uses');
  const jwk = await key.publicJwk();
  const pub = await subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.equal(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, new Uint8Array(signature), data), true);
  const thumb = await key.thumbprint();
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  const expected = Buffer.from(await subtle.digest('SHA-256', new TextEncoder().encode(canonical))).toString('base64url');
  assert.equal(thumb, expected);
  assert.equal(await createWebDeviceKey(deps(kv)).thumbprint(), thumb, 'same key after a reload');
  await key.reset();
  assert.notEqual(await key.thumbprint(), thumb, 'new key after reset');
  await assert.rejects(key.sign(new Uint8Array(0)), (e: { code?: string }) => e.code === 'invalid_argument');
  await assert.rejects(key.sign(new Uint8Array(64 * 1024 + 1)), (e: { code?: string }) => e.code === 'invalid_argument');
});

test('sign-out wipe: clear() removes memory values, persisted values, the encryption key and the device key', async () => {
  const kv = createMemoryKv();
  const { secureStorage, deviceKey } = createWebSecurity(deps(kv));
  await secureStorage.set('sync.session', 'm');
  await secureStorage.set('persist:refresh', SECRET);
  const before = await deviceKey.thumbprint();
  await secureStorage.clear();
  assert.deepEqual(await kv.keys(), []);
  assert.equal(await secureStorage.get('sync.session'), null);
  assert.equal(await secureStorage.get('persist:refresh'), null);
  assert.notEqual(await deviceKey.thumbprint(), before, 'a new device key after sign-out');
  await secureStorage.set('persist:refresh', 'again');
  assert.equal(await createWebSecureStorage(deps(kv)).get('persist:refresh'), 'again', 'a new encryption key works after the wipe');
});

test('store failures surface as storage_unavailable without detail; a broken store never falls back to plaintext', async () => {
  const broken: SecureKv = {
    get: async () => {
      throw new Error('QuotaExceededError for persist:refresh');
    },
    put: async () => {
      throw new Error('disk full');
    },
    delete: async () => undefined,
    clear: async () => undefined,
    keys: async () => [],
  };
  const storage = createWebSecureStorage(deps(broken));
  await assert.rejects(storage.set('persist:refresh', SECRET), (e: { code?: string; message?: string }) => e.code === 'storage_unavailable' && !e.message!.includes('persist'));
  await assert.rejects(storage.get('persist:refresh'), (e: { code?: string }) => e.code === 'storage_unavailable');
  await storage.set('sync.session', 'still works in memory');
  assert.equal(await storage.get('sync.session'), 'still works in memory');
});

test('createWebPlatform: persistent store and device key when the environment has them, memory otherwise', () => {
  const env = (security: WebEnvironment['security']): WebEnvironment => ({ supportsCapture: false, timers: { now: () => 0, setTimer: () => 0, clearTimer: () => undefined }, security });
  const withSecurity = createWebPlatform({ env: env(createWebSecurity(deps())) });
  assert.equal(withSecurity.secureStorage.protection, 'non-extractable-key');
  assert.equal(withSecurity.deviceKey?.algorithm, 'ES256');
  const without = createWebPlatform({ env: env(null) });
  assert.equal(without.secureStorage.protection, 'memory');
  assert.equal(without.deviceKey, undefined);
});
