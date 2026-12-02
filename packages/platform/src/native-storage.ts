// Secure storage installed by the mobile shell (ADR-020, ISS-058).
//
// The UI bundle (app.js) is identical in every shell and builds its PlatformServices
// with createDefaultPlatform(). In the Capacitor app, dist/web/native-shell.js runs
// first and, when the native SecureStorage plugin is compiled in, installs a store
// backed by the iOS Keychain (kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, never
// synchronised to iCloud) or the Android Keystore (an AES-GCM key per item, kept in the
// Keystore; ciphertext in the app's private preferences). createDefaultPlatform() then
// uses it instead of the browser store. Installed once, frozen, read-only.
import type { SecureStorage } from '@synclife/contracts';
import type { ProtectedSecureStorage, SecureStorageProtection } from './web-secure-storage';

export const NATIVE_SECURE_STORAGE_GLOBAL = 'synclifeNativeSecureStorage';

const PROTECTIONS: readonly SecureStorageProtection[] = ['hardware', 'os', 'non-extractable-key', 'memory'];

function isProtectedStorage(x: unknown): x is ProtectedSecureStorage {
  if (typeof x !== 'object' || x === null) return false;
  const s = x as Partial<ProtectedSecureStorage>;
  return (
    typeof s.get === 'function' &&
    typeof s.set === 'function' &&
    typeof s.delete === 'function' &&
    typeof s.clear === 'function' &&
    PROTECTIONS.includes(s.protection as SecureStorageProtection)
  );
}

export function getNativeSecureStorage(globalObject: object = globalThis): ProtectedSecureStorage | null {
  const candidate = (globalObject as Record<string, unknown>)[NATIVE_SECURE_STORAGE_GLOBAL];
  return isProtectedStorage(candidate) ? candidate : null;
}

/** Publishes the shell's store: a frozen facade, installed at most once. */
export function installNativeSecureStorage(globalObject: object, storage: SecureStorage, protection: SecureStorageProtection): boolean {
  if (!PROTECTIONS.includes(protection) || Object.prototype.hasOwnProperty.call(globalObject, NATIVE_SECURE_STORAGE_GLOBAL)) return false;
  if (typeof storage?.get !== 'function' || typeof storage.set !== 'function' || typeof storage.delete !== 'function' || typeof storage.clear !== 'function') return false;
  const facade: ProtectedSecureStorage = Object.freeze({
    protection,
    get: (key: string) => storage.get(key),
    set: (key: string, value: string) => storage.set(key, value),
    delete: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
  });
  Object.defineProperty(globalObject, NATIVE_SECURE_STORAGE_GLOBAL, { value: facade, writable: false, configurable: false, enumerable: false });
  return true;
}
