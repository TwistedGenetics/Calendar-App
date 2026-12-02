// Memory-only SecureStorage (protection 'memory'). The fallback wherever nothing better
// exists: browsers without IndexedDB, WebCrypto or a secure context, and desktops where
// Electron safeStorage is unavailable. Nothing survives a reload.
import { assertSecureKey, assertSecureValue } from './validation';
import type { ProtectedSecureStorage } from './web-secure-storage';

export function createMemorySecureStorage(): ProtectedSecureStorage {
  const values = new Map<string, string>();
  return {
    protection: 'memory',
    async get(key) {
      assertSecureKey(key);
      return values.get(key) ?? null;
    },
    async set(key, value) {
      assertSecureKey(key);
      assertSecureValue(value);
      values.set(key, value);
    },
    async delete(key) {
      assertSecureKey(key);
      values.delete(key);
    },
    async clear() {
      values.clear();
    },
  };
}
