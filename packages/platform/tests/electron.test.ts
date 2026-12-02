import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LocalNotification } from '@synclife/contracts';
import {
  createDefaultPlatform,
  createElectronPlatform,
  ELECTRON_BRIDGE_GLOBAL,
  errorResult,
  errorToBridgeResult,
  getElectronBridge,
  GENERIC_NOTIFICATION_TITLE,
  okResult,
  PlatformError,
  type BridgeFile,
  type BridgeResult,
  type ElectronBridge,
} from '@synclife/platform';
import { PDF_BYTES, PNG_BYTES, rejectsWithCode, SYNTHETIC_TOKEN } from './helpers';

function fakeBridge(overrides: Partial<ElectronBridge> = {}) {
  const calls: { method: string; args: unknown[] }[] = [];
  const store = new Map<string, string>();
  const record =
    <T>(method: string, fn: (...args: never[]) => BridgeResult<T>) =>
    async (...args: unknown[]) => {
      calls.push({ method, args });
      return (fn as (...a: unknown[]) => BridgeResult<T>)(...args);
    };
  let file: BridgeFile | null = null;
  const bridge: ElectronBridge = {
    version: 1,
    secureProtection: 'os',
    pickFile: record('pickFile', () => okResult(file)),
    secureGet: record('secureGet', (key: string) => okResult(store.get(key) ?? null)),
    secureSet: record('secureSet', (key: string, value: string) => {
      store.set(key, value);
      return okResult(null);
    }),
    secureDelete: record('secureDelete', (key: string) => {
      store.delete(key);
      return okResult(null);
    }),
    secureClear: record('secureClear', () => {
      store.clear();
      return okResult(null);
    }),
    notificationPermission: record('notificationPermission', () => okResult('granted' as const)),
    requestNotificationPermission: record('requestNotificationPermission', () => okResult('granted' as const)),
    scheduleNotification: record('scheduleNotification', () => okResult(null)),
    cancelNotification: record('cancelNotification', () => okResult(null)),
    ...overrides,
  };
  return { bridge, calls, store, setFile: (f: BridgeFile | null) => (file = f) };
}

test('createElectronPlatform requires a compatible bridge', () => {
  assert.throws(() => createElectronPlatform(undefined as never), PlatformError);
  assert.throws(() => createElectronPlatform({ ...fakeBridge().bridge, version: 2 }), PlatformError);
  const platform = createElectronPlatform(fakeBridge().bridge);
  assert.equal(platform.kind, 'electron');
  assert.equal(platform.capturePhoto, undefined);
});

test('getElectronBridge and createDefaultPlatform detect the preload bridge', () => {
  const { bridge } = fakeBridge();
  assert.equal(getElectronBridge({}), undefined);
  assert.equal(getElectronBridge({ [ELECTRON_BRIDGE_GLOBAL]: { version: 99 } }), undefined);
  assert.equal(getElectronBridge({ [ELECTRON_BRIDGE_GLOBAL]: bridge }), bridge);
  assert.equal(createDefaultPlatform({ [ELECTRON_BRIDGE_GLOBAL]: bridge }).kind, 'electron');
  assert.equal(createDefaultPlatform({}).kind, 'web');
});

test('pickFile sends normalised filters and copies returned bytes', async () => {
  const { bridge, calls, setFile } = fakeBridge();
  const platform = createElectronPlatform(bridge);
  const data = new Uint8Array(PNG_BYTES);
  setFile({ name: 'scan.png', mimeType: 'image/png', size: data.byteLength, data });
  const file = await platform.pickFile({ accept: ['image/png', '.pdf'] });
  assert.deepEqual(calls[0], { method: 'pickFile', args: [['application/pdf', 'image/png']] });
  assert.ok(file);
  data[0] = 0; // mutating the bridge buffer must not affect the picked file
  assert.deepEqual(await file.bytes(), PNG_BYTES);
  setFile(null);
  assert.equal(await platform.pickFile({ accept: ['image/*'] }), null);
});

test('pickFile rejects malformed or mismatched bridge files', async () => {
  const { bridge, setFile } = fakeBridge();
  const platform = createElectronPlatform(bridge, { maxFileBytes: 64 });
  setFile({ name: 'scan.png', mimeType: 'image/png', size: 999, data: PNG_BYTES });
  await rejectsWithCode(platform.pickFile({ accept: ['image/*'] }), 'internal');
  setFile({ name: 'scan.pdf', mimeType: 'application/pdf', size: PDF_BYTES.byteLength, data: PDF_BYTES });
  await rejectsWithCode(platform.pickFile({ accept: ['image/*'] }), 'unsupported_type');
  const big = new Uint8Array(100);
  setFile({ name: 'big.png', mimeType: 'image/png', size: 100, data: big });
  await rejectsWithCode(platform.pickFile({ accept: ['image/*'] }), 'file_too_large');
});

test('bridge errors become PlatformErrors; thrown errors never leak their message', async () => {
  const platform = createElectronPlatform(
    fakeBridge({
      secureGet: async () => errorResult('storage_unavailable', 'Secure storage is not available'),
      secureSet: async () => {
        throw new Error(`leaked ${SYNTHETIC_TOKEN}`);
      },
      secureClear: async () => ({ ok: 'yes' }) as never,
    }).bridge,
  );
  await rejectsWithCode(platform.secureStorage.get('auth.session'), 'storage_unavailable');
  try {
    await platform.secureStorage.set('auth.session', SYNTHETIC_TOKEN);
    assert.fail('should reject');
  } catch (error) {
    assert.equal((error as PlatformError).code, 'internal');
    assert.ok(!(error as Error).message.includes(SYNTHETIC_TOKEN));
  }
  await rejectsWithCode(platform.secureStorage.clear(), 'internal');
});

test("secure storage: 'os' through the bridge when main can encrypt; memory in the renderer otherwise (never IPC)", async () => {
  const os = fakeBridge();
  const osStorage = createElectronPlatform(os.bridge).secureStorage;
  assert.equal(osStorage.protection, 'os');
  for (const protection of ['memory', undefined, 'hardware']) {
    const { bridge, calls } = fakeBridge({ secureProtection: protection as never });
    const storage = createElectronPlatform(bridge).secureStorage;
    assert.equal(storage.protection, 'memory', String(protection));
    await storage.set('auth.session', SYNTHETIC_TOKEN);
    assert.equal(await storage.get('auth.session'), SYNTHETIC_TOKEN);
    assert.deepEqual(calls.filter((c) => c.method.startsWith('secure')), [], 'nothing crossed IPC');
  }
});

test('secure storage round-trips through the bridge and validates in the renderer', async () => {
  const { bridge, calls } = fakeBridge();
  const storage = createElectronPlatform(bridge).secureStorage;
  await storage.set('auth.session', SYNTHETIC_TOKEN);
  assert.equal(await storage.get('auth.session'), SYNTHETIC_TOKEN);
  await storage.delete('auth.session');
  assert.equal(await storage.get('auth.session'), null);
  const before = calls.length;
  await rejectsWithCode(storage.set('bad key', 'v'), 'invalid_argument');
  assert.equal(calls.length, before, 'invalid input never crosses IPC');
});

test('hide-details notifications are redacted before crossing IPC', async () => {
  const { bridge, calls } = fakeBridge();
  const platform = createElectronPlatform(bridge);
  const n: LocalNotification = {
    id: 'shift-1',
    title: 'Synthetic late shift',
    body: 'Ward 4 at 14:00',
    at: '2026-12-02T13:00:00Z',
    privacy: 'hide-details',
  };
  await platform.notifications.schedule(n);
  const sent = calls.find((c) => c.method === 'scheduleNotification')!.args[0] as LocalNotification;
  assert.equal(sent.title, GENERIC_NOTIFICATION_TITLE);
  assert.ok(!JSON.stringify(sent).includes('Ward'));
  await platform.notifications.schedule({ ...n, id: 'shift-2', privacy: 'show' });
  const shown = calls.filter((c) => c.method === 'scheduleNotification')[1]!.args[0] as LocalNotification;
  assert.equal(shown.body, 'Ward 4 at 14:00');
  assert.equal(await platform.notifications.permission(), 'granted');
  assert.equal(await platform.notifications.requestPermission(), 'granted');
  await platform.notifications.cancel('shift-1');
  await rejectsWithCode(platform.notifications.cancel(''), 'invalid_argument');
});

test('errorToBridgeResult keeps PlatformError codes and hides other errors', () => {
  assert.deepEqual(errorToBridgeResult(new PlatformError('file_too_large', 'File is too large')), {
    ok: false,
    error: { code: 'file_too_large', message: 'File is too large' },
  });
  const hidden = errorToBridgeResult(new Error('/Users/someone/secret/path'));
  assert.equal(hidden.ok, false);
  assert.ok(!hidden.ok && !hidden.error.message.includes('/Users'));
});
