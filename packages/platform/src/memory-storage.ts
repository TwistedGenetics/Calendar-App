// Memory-only SecureStorage. Used on the web, where no storage the page can
// reach (localStorage, sessionStorage, IndexedDB, cookies, Cache API) is safe
// for tokens: anything readable by script survives XSS and disk forensics.
// Consequence: web sessions end when the tab closes or reloads.
import type { SecureStorage } from '@synclife/contracts';
import { assertSecureKey, assertSecureValue } from './validation';

export function createMemorySecureStorage(): SecureStorage {
  const values = new Map<string, string>();
  return {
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
