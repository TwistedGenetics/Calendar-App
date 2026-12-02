// Mobile shell: Keychain / Keystore secure storage for the UI (ADR-020, ISS-058).
//
// Uses the native half of @aparajita/capacitor-secure-storage 8.0.1 (declared in
// apps/mobile/package.json) through the Capacitor bridge, the same way as the OCR
// plugins: only when the native side declares the plugin and the four methods below.
// The plugin's own JavaScript is not needed. Native methods (read from its 8.0.1 source):
//   internalSetItem({ prefixedKey, data, sync, access })   iOS: KeychainSwift set(withAccess:)
//   internalGetItem({ prefixedKey, sync }) -> { data }      Android: AES-GCM key per item in
//   internalRemoveItem({ prefixedKey, sync })                the AndroidKeyStore, ciphertext in
//   internalClearItemsWithPrefix({ prefix, sync })          private SharedPreferences
// iOS items: access 3 = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, sync false =
// never in iCloud Keychain, so they never leave the device or migrate to another one.
// Values are passed as they are (strings); keys are prefixed so clear() only removes ours.
import {
  assertSecureKey,
  assertSecureValue,
  installNativeSecureStorage,
  nativeStorageProtection,
  PlatformError,
  type ProtectedSecureStorage,
} from '@synclife/platform';
import { nativePlatform, nativePlugin } from './native-bridge';

export const NATIVE_STORAGE_PLUGIN = {
  name: 'SecureStorage',
  methods: ['internalSetItem', 'internalGetItem', 'internalRemoveItem', 'internalClearItemsWithPrefix'],
} as const;
/** Same prefix as the plugin-JS path in @synclife/platform (createCapacitorPlatform). */
export const NATIVE_KEY_PREFIX = 'synclife_';
/** @aparajita/capacitor-secure-storage KeychainAccess.afterFirstUnlockThisDeviceOnly */
export const KEYCHAIN_ACCESS_AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY = 3;

interface SecureStorageNativeMethods {
  internalSetItem(options: { prefixedKey: string; data: string; sync: false; access: number }): Promise<unknown>;
  internalGetItem(options: { prefixedKey: string; sync: false }): Promise<{ data?: unknown } | null | undefined>;
  internalRemoveItem(options: { prefixedKey: string; sync: false }): Promise<unknown>;
  internalClearItemsWithPrefix(options: { prefix: string; sync: false }): Promise<unknown>;
}

export type NativeStorageStatus =
  | { registered: true; platform: 'ios' | 'android'; protection: 'hardware' | 'os' }
  | { registered: false; reason: 'not-native' | 'unsupported-platform' | 'plugin-missing' | 'already-registered' };

async function guarded<T>(op: () => Promise<T>): Promise<T> {
  try {
    return await op();
  } catch {
    // Native error messages can name keys; never pass them on.
    throw new PlatformError('storage_unavailable', 'Secure storage operation failed');
  }
}

/** The Keychain/Keystore store over the bridge (exported for tests). */
export function createBridgeSecureStorage(plugin: SecureStorageNativeMethods, protection: 'hardware' | 'os'): ProtectedSecureStorage {
  const prefixed = (key: string) => `${NATIVE_KEY_PREFIX}${key}`;
  return {
    protection,
    async get(key) {
      assertSecureKey(key);
      const result = await guarded(() => plugin.internalGetItem({ prefixedKey: prefixed(key), sync: false }));
      const data = result?.data;
      if (data === null || data === undefined) return null;
      if (typeof data !== 'string') throw new PlatformError('storage_unavailable', 'Unexpected secure storage value');
      return data;
    },
    async set(key, value) {
      assertSecureKey(key);
      assertSecureValue(value);
      await guarded(() => plugin.internalSetItem({ prefixedKey: prefixed(key), data: value, sync: false, access: KEYCHAIN_ACCESS_AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }));
    },
    async delete(key) {
      assertSecureKey(key);
      await guarded(() => plugin.internalRemoveItem({ prefixedKey: prefixed(key), sync: false }));
    },
    async clear() {
      await guarded(() => plugin.internalClearItemsWithPrefix({ prefix: NATIVE_KEY_PREFIX, sync: false }));
    },
  };
}

/** Installs the native store when this is the iOS/Android app and the plugin is compiled in. */
export function registerNativeSecureStorage(globalObject: object = globalThis): NativeStorageStatus {
  const native = nativePlatform(globalObject);
  if (!native.ok) return { registered: false, reason: native.reason };
  const plugin = nativePlugin<SecureStorageNativeMethods>(native.cap, NATIVE_STORAGE_PLUGIN.name, NATIVE_STORAGE_PLUGIN.methods);
  if (!plugin) return { registered: false, reason: 'plugin-missing' };
  const protection = nativeStorageProtection(native.platform);
  if (!installNativeSecureStorage(globalObject, createBridgeSecureStorage(plugin, protection), protection)) return { registered: false, reason: 'already-registered' };
  return { registered: true, platform: native.platform, protection };
}
