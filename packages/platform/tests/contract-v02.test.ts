// Contract v0.2.0 adoption (platform-001): typed error codes from
// @synclife/contracts, deliversWhenClosed, and the SecureStorage behaviour the
// sync client relies on, checked against every adapter. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PlatformErrorCode, PlatformErrorShape, PlatformServices } from '@synclife/contracts';
import {
  createCapacitorPlatform,
  createElectronPlatform,
  createWebPlatform,
  isPlatformErrorCode,
  okResult,
  PLATFORM_ERROR_CODES,
  PlatformError,
  toPlatformErrorShape,
  type CapacitorPlugins,
  type ElectronBridge,
} from '@synclife/platform';
import { FakeTimers } from './helpers';
import { checkSecureStorageConformance } from './secure-storage-conformance';

const NOW = Date.parse('2026-12-01T10:30:00Z');

function webPlatform(): PlatformServices {
  return createWebPlatform({ env: { supportsCapture: false, timers: new FakeTimers(NOW) } });
}

function electronPlatform(): PlatformServices {
  const store = new Map<string, string>();
  const bridge: ElectronBridge = {
    version: 1,
    pickFile: async () => okResult(null),
    secureGet: async (key) => okResult(store.get(key) ?? null),
    secureSet: async (key, value) => (store.set(key, value), okResult(null)),
    secureDelete: async (key) => (store.delete(key), okResult(null)),
    secureClear: async () => (store.clear(), okResult(null)),
    notificationPermission: async () => okResult('granted' as const),
    requestNotificationPermission: async () => okResult('granted' as const),
    scheduleNotification: async () => okResult(null),
    cancelNotification: async () => okResult(null),
  };
  return createElectronPlatform(bridge);
}

function capacitorPlatform(platform: 'ios' | 'android'): PlatformServices {
  const keychain = new Map<string, string>();
  const plugins: CapacitorPlugins = {
    platform,
    now: () => NOW,
    filePicker: { pickFiles: async () => ({ files: [] }) },
    secureStorage: {
      get: async (k) => keychain.get(k) ?? null,
      set: async (k, v) => void keychain.set(k, v),
      remove: async (k) => keychain.delete(k),
      clear: async () => keychain.clear(),
      setKeyPrefix: async () => undefined,
      setSynchronize: async () => undefined,
      setDefaultKeychainAccess: async () => undefined,
    },
    localNotifications: {
      checkPermissions: async () => ({ display: 'granted' }),
      requestPermissions: async () => ({ display: 'granted' }),
      schedule: async () => ({}),
      cancel: async () => undefined,
    },
  };
  return createCapacitorPlatform(plugins);
}

test('error codes are exactly the contract PlatformErrorCode union (platform-001)', () => {
  const expected: PlatformErrorCode[] = ['invalid_argument', 'unsupported_type', 'file_too_large', 'permission_denied', 'unavailable', 'storage_unavailable', 'internal'];
  assert.deepEqual([...PLATFORM_ERROR_CODES].sort(), [...expected].sort());
  assert.ok(Object.isFrozen(PLATFORM_ERROR_CODES));
  for (const code of expected) assert.equal(isPlatformErrorCode(code), true, code);
  for (const bad of ['toString', 'constructor', '__proto__', 'INTERNAL', '', 42, null]) assert.equal(isPlatformErrorCode(bad), false, String(bad));
});

test('PlatformError satisfies PlatformErrorShape; foreign errors become a safe internal shape', () => {
  const shape: PlatformErrorShape = new PlatformError('file_too_large', 'File is too large');
  assert.equal(shape.code, 'file_too_large');
  assert.deepEqual(toPlatformErrorShape(new PlatformError('permission_denied', 'No camera access')), { code: 'permission_denied', message: 'No camera access' });
  assert.deepEqual(toPlatformErrorShape(new Error('/Users/someone/secret path')), { code: 'internal', message: 'Platform operation failed' });
  assert.deepEqual(toPlatformErrorShape('boom', 'Could not open the file'), { code: 'internal', message: 'Could not open the file' });
});

test('deliversWhenClosed: true only where the OS schedules reminders (iOS, Android)', () => {
  assert.equal(webPlatform().notifications.deliversWhenClosed, false);
  assert.equal(electronPlatform().notifications.deliversWhenClosed, false);
  assert.equal(capacitorPlatform('ios').notifications.deliversWhenClosed, true);
  assert.equal(capacitorPlatform('android').notifications.deliversWhenClosed, true);
});

test('SecureStorage conformance: web (memory only)', async () => {
  await checkSecureStorageConformance(webPlatform().secureStorage, 'web');
});

test('SecureStorage conformance: Electron renderer adapter over the bridge', async () => {
  await checkSecureStorageConformance(electronPlatform().secureStorage, 'electron');
});

test('SecureStorage conformance: Capacitor Keychain (iOS) and Keystore (Android) adapter', async () => {
  await checkSecureStorageConformance(capacitorPlatform('ios').secureStorage, 'ios');
  await checkSecureStorageConformance(capacitorPlatform('android').secureStorage, 'android');
});
