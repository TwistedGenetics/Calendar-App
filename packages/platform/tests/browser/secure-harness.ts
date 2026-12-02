// Page script for web-secure-storage.browser.test.ts: the real module with the real
// browser dependencies (IndexedDB, WebCrypto), exposed to the test as window.secure.
import { browserSecureStorageDeps, createWebSecurity, WEB_SECURE_DB_NAME } from '../../src/web-secure-storage';

const deps = browserSecureStorageDeps(window);
const security = deps ? createWebSecurity(deps) : null;

/** Raw IndexedDB contents: keys, and for each value whether it is a CryptoKey (and exportable) or bytes. */
async function rawDump(): Promise<{ name: string; kind: string; extractable?: boolean; bytes?: number[] }[]> {
  const dbs = await indexedDB.databases();
  if (!dbs.some((d) => d.name === WEB_SECURE_DB_NAME)) return [];
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open(WEB_SECURE_DB_NAME);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  try {
    if (!db.objectStoreNames.contains('kv')) return [];
    const tx = db.transaction('kv', 'readonly');
    const store = tx.objectStore('kv');
    const [keys, values] = await Promise.all([
      new Promise<IDBValidKey[]>((res) => (store.getAllKeys().onsuccess = (e) => res((e.target as IDBRequest<IDBValidKey[]>).result))),
      new Promise<unknown[]>((res) => (store.getAll().onsuccess = (e) => res((e.target as IDBRequest<unknown[]>).result))),
    ]);
    return keys.map((k, i) => {
      const v = values[i] as Record<string, unknown>;
      if (v instanceof CryptoKey) return { name: String(k), kind: `CryptoKey:${v.type}`, extractable: v.extractable };
      if (v && (v as { privateKey?: unknown }).privateKey instanceof CryptoKey) return { name: String(k), kind: 'CryptoKeyPair', extractable: ((v as unknown as CryptoKeyPair).privateKey).extractable };
      if (v && (v as { data?: unknown }).data instanceof ArrayBuffer) return { name: String(k), kind: 'record', bytes: [...new Uint8Array((v as { data: ArrayBuffer }).data)] };
      return { name: String(k), kind: typeof v };
    });
  } finally {
    db.close();
  }
}

/** Tries to export every key stored in IndexedDB; returns the outcome per key. */
async function tryExport(): Promise<string[]> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open(WEB_SECURE_DB_NAME);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  const get = (name: string) =>
    new Promise<unknown>((res) => (db.transaction('kv', 'readonly').objectStore('kv').get(name).onsuccess = (e) => res((e.target as IDBRequest).result)));
  const out: string[] = [];
  const aes = (await get('key:aes-gcm')) as CryptoKey;
  const pair = (await get('key:device-es256')) as CryptoKeyPair;
  for (const [label, key, format] of [
    ['aes raw', aes, 'raw'],
    ['aes jwk', aes, 'jwk'],
    ['private pkcs8', pair.privateKey, 'pkcs8'],
    ['private jwk', pair.privateKey, 'jwk'],
  ] as const) {
    try {
      await crypto.subtle.exportKey(format, key);
      out.push(`${label}: EXPORTED`);
    } catch (e) {
      out.push(`${label}: ${(e as Error).name}`);
    }
  }
  db.close();
  return out;
}

async function verify(jwk: JsonWebKey, data: number[], sig: number[]): Promise<boolean> {
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, new Uint8Array(sig), new Uint8Array(data));
}

(window as unknown as { secure: unknown }).secure = {
  available: security !== null,
  protection: security?.secureStorage.protection ?? null,
  get: (k: string) => security!.secureStorage.get(k),
  set: (k: string, v: string) => security!.secureStorage.set(k, v),
  clear: () => security!.secureStorage.clear(),
  thumbprint: () => security!.deviceKey.thumbprint(),
  publicJwk: () => security!.deviceKey.publicJwk(),
  sign: async (bytes: number[]) => [...(await security!.deviceKey.sign(new Uint8Array(bytes)))],
  verify,
  rawDump,
  tryExport,
  databases: async () => (await indexedDB.databases()).map((d) => d.name),
};
