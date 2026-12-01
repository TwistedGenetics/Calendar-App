import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createCapacitorPlatform,
  GENERIC_NOTIFICATION_BODY,
  GENERIC_NOTIFICATION_TITLE,
  isCancellation,
  KEYCHAIN_AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  notificationNumericId,
  PlatformError,
  SECURE_KEY_PREFIX,
  type CapacitorNotificationSchema,
  type CapacitorPlugins,
} from '@synclife/platform';
import { JPEG_BYTES, PDF_BYTES, PNG_BYTES, rejectsWithCode, SYNTHETIC_TOKEN } from './helpers';

const NOW = Date.parse('2026-12-01T10:30:00Z');

function setup(overrides: Partial<CapacitorPlugins> = {}) {
  const log: string[] = [];
  const keychain = new Map<string, unknown>();
  const scheduled: CapacitorNotificationSchema[] = [];
  const cancelled: number[] = [];
  const files = new Map<string, Uint8Array>([
    ['capacitor://localhost/_capacitor_file_/photo.jpg', JPEG_BYTES],
    ['capacitor://localhost/_capacitor_file_/rota.pdf', PDF_BYTES],
    ['capacitor://localhost/_capacitor_file_/fake.png', PDF_BYTES],
  ]);
  let display = 'prompt';
  let cameraState = 'prompt';
  let pickResult: { name: string; mimeType: string; size: number; webPath?: string }[] | Error = [];
  let photoResult: { webPath?: string; metadata?: { format?: string; size?: number } } | Error = {
    webPath: 'capacitor://localhost/_capacitor_file_/photo.jpg',
    metadata: { format: 'jpeg', size: JPEG_BYTES.byteLength },
  };
  const plugins: CapacitorPlugins = {
    platform: 'ios',
    now: () => NOW,
    readWebPath: async (p) => {
      log.push(`read ${p}`);
      const bytes = files.get(p);
      if (!bytes) throw new Error('missing');
      return bytes;
    },
    camera: {
      checkPermissions: async () => ({ camera: cameraState }),
      requestPermissions: async (o) => {
        log.push(`camera.request ${JSON.stringify(o)}`);
        cameraState = 'granted';
        return { camera: cameraState };
      },
      takePhoto: async (o) => {
        log.push(`takePhoto ${JSON.stringify(o)}`);
        if (photoResult instanceof Error) throw photoResult;
        return photoResult;
      },
    },
    filePicker: {
      pickFiles: async (o) => {
        log.push(`pickFiles ${JSON.stringify(o)}`);
        if (pickResult instanceof Error) throw pickResult;
        return { files: pickResult };
      },
    },
    secureStorage: {
      get: async (k, convertDate) => {
        log.push(`get ${k} ${convertDate}`);
        return keychain.has(k) ? keychain.get(k) : null;
      },
      set: async (k, v) => {
        keychain.set(k, v);
      },
      remove: async (k) => keychain.delete(k),
      clear: async () => keychain.clear(),
      setKeyPrefix: async (p) => void log.push(`prefix ${p}`),
      setSynchronize: async (s) => void log.push(`sync ${s}`),
      setDefaultKeychainAccess: async (a) => void log.push(`access ${a}`),
    },
    localNotifications: {
      checkPermissions: async () => ({ display }),
      requestPermissions: async () => {
        display = 'granted';
        return { display };
      },
      schedule: async ({ notifications }) => {
        scheduled.push(...notifications);
        return { notifications: notifications.map((n) => ({ id: n.id })) };
      },
      cancel: async ({ notifications }) => {
        cancelled.push(...notifications.map((n) => n.id));
      },
    },
    ...overrides,
  };
  return {
    platform: createCapacitorPlatform(plugins, { maxFileBytes: 1024 }),
    plugins,
    log,
    keychain,
    scheduled,
    cancelled,
    setPick: (r: typeof pickResult) => (pickResult = r),
    setPhoto: (r: typeof photoResult) => (photoResult = r),
    setCamera: (s: string) => (cameraState = s),
  };
}

test('refuses to run on the web, where plugin storage falls back to localStorage', () => {
  const base = setup().plugins;
  assert.throws(() => createCapacitorPlatform({ ...base, platform: 'web' }), PlatformError);
  assert.equal(createCapacitorPlatform({ ...base, platform: 'android' }).kind, 'android');
  assert.equal(setup().platform.kind, 'ios');
});

test('secure storage configures keychain policy before first use and round-trips', async () => {
  const { platform, log, keychain } = setup();
  await platform.secureStorage.set('auth.session', SYNTHETIC_TOKEN);
  assert.deepEqual(log.slice(0, 3), [
    `prefix ${SECURE_KEY_PREFIX}`,
    'sync false',
    `access ${KEYCHAIN_AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY}`,
  ]);
  assert.equal(keychain.get('auth.session'), SYNTHETIC_TOKEN);
  assert.equal(await platform.secureStorage.get('auth.session'), SYNTHETIC_TOKEN);
  assert.ok(log.includes('get auth.session false'), 'date conversion disabled');
  await platform.secureStorage.delete('auth.session');
  assert.equal(await platform.secureStorage.get('auth.session'), null);
  await platform.secureStorage.set('a', '1');
  await platform.secureStorage.clear();
  assert.equal(keychain.size, 0);
  assert.equal(log.filter((l) => l.startsWith('sync')).length, 1, 'configured once');
});

test('secure storage fails closed when the keychain policy cannot be set', async () => {
  const base = setup().plugins;
  const keychain = new Map<string, string>();
  const platform = createCapacitorPlatform({
    ...base,
    secureStorage: {
      ...base.secureStorage,
      set: async (k, v) => void keychain.set(k, v),
      setSynchronize: async () => {
        throw new Error('not supported');
      },
    },
  });
  await rejectsWithCode(platform.secureStorage.set('auth.session', SYNTHETIC_TOKEN), 'storage_unavailable');
  assert.equal(keychain.size, 0);
});

test('secure storage hides plugin errors and rejects non-string values', async () => {
  const base = setup().plugins;
  const platform = createCapacitorPlatform({
    ...base,
    secureStorage: {
      ...base.secureStorage,
      get: async () => 42,
      set: async () => {
        throw new Error(`keychain said ${SYNTHETIC_TOKEN}`);
      },
    },
  });
  await rejectsWithCode(platform.secureStorage.get('k'), 'storage_unavailable');
  try {
    await platform.secureStorage.set('k', SYNTHETIC_TOKEN);
    assert.fail('should reject');
  } catch (error) {
    assert.equal((error as PlatformError).code, 'storage_unavailable');
    assert.ok(!(error as Error).message.includes(SYNTHETIC_TOKEN));
  }
});

test('notifications: hide-details uses the generic text, ids are stable 31-bit ints', async () => {
  const { platform, scheduled, cancelled } = setup();
  assert.equal(await platform.notifications.permission(), 'prompt');
  await rejectsWithCode(
    platform.notifications.schedule({ id: 'n1', title: 'T', body: 'B', at: '2026-12-01T12:00:00Z', privacy: 'show' }),
    'permission_denied',
  );
  assert.equal(await platform.notifications.requestPermission(), 'granted');
  await platform.notifications.schedule({
    id: 'shift-7',
    title: 'Synthetic night shift',
    body: 'Ward 2 at 19:30',
    at: '2026-12-01T18:30:00Z',
    privacy: 'hide-details',
  });
  const n = scheduled[0]!;
  assert.equal(n.title, GENERIC_NOTIFICATION_TITLE);
  assert.equal(n.body, GENERIC_NOTIFICATION_BODY);
  assert.equal(n.id, notificationNumericId('shift-7'));
  assert.ok(Number.isInteger(n.id) && n.id > 0 && n.id <= 0x7fffffff);
  assert.equal(n.schedule?.at?.toISOString(), '2026-12-01T18:30:00.000Z');
  assert.equal(n.schedule?.allowWhileIdle, true);
  assert.ok(!JSON.stringify(scheduled).includes('Ward'));

  // Slightly late: delivered promptly; too late: rejected.
  await platform.notifications.schedule({ id: 'late', title: 'T', body: 'B', at: '2026-12-01T10:29:30Z', privacy: 'show' });
  assert.equal(scheduled[1]!.schedule?.at?.getTime(), NOW + 1000);
  await rejectsWithCode(
    platform.notifications.schedule({ id: 'old', title: 'T', body: 'B', at: '2026-12-01T09:00:00Z', privacy: 'show' }),
    'invalid_argument',
  );
  await platform.notifications.cancel('shift-7');
  assert.deepEqual(cancelled, [notificationNumericId('shift-7')]);
});

test('notificationNumericId is deterministic and spreads ids', () => {
  assert.equal(notificationNumericId('abc'), notificationNumericId('abc'));
  const ids = new Set(Array.from({ length: 1000 }, (_, i) => notificationNumericId(`event-${i}`)));
  assert.equal(ids.size, 1000);
});

test('pickFile passes MIME types, reads bytes lazily and checks content', async () => {
  const { platform, log, setPick } = setup();
  setPick([{ name: 'rota.pdf', mimeType: 'application/pdf', size: PDF_BYTES.byteLength, webPath: 'capacitor://localhost/_capacitor_file_/rota.pdf' }]);
  const file = await platform.pickFile({ accept: ['application/pdf', 'image/png'] });
  assert.ok(log.includes('pickFiles {"types":["application/pdf","image/png"],"limit":1,"readData":false}'));
  assert.ok(file);
  assert.equal(log.some((l) => l.startsWith('read')), false, 'bytes not read until requested');
  assert.deepEqual(await file.bytes(), PDF_BYTES);

  setPick([{ name: 'fake.png', mimeType: 'image/png', size: PDF_BYTES.byteLength, webPath: 'capacitor://localhost/_capacitor_file_/fake.png' }]);
  const fake = await platform.pickFile({ accept: ['image/png'] });
  await rejectsWithCode(fake!.bytes(), 'unsupported_type');

  setPick([{ name: 'big.pdf', mimeType: 'application/pdf', size: 5000, webPath: 'x' }]);
  await rejectsWithCode(platform.pickFile({ accept: ['.pdf'] }), 'file_too_large');
  setPick([]);
  assert.equal(await platform.pickFile({ accept: ['.pdf'] }), null);
  setPick(new Error('pickFiles canceled.'));
  assert.equal(await platform.pickFile({ accept: ['.pdf'] }), null);
  setPick(new Error('Something else'));
  await rejectsWithCode(platform.pickFile({ accept: ['.pdf'] }), 'internal');
});

test('capturePhoto asks for camera permission, never saves to the gallery and verifies the image', async () => {
  const { platform, log, setPhoto, setCamera } = setup();
  const photo = await platform.capturePhoto!();
  assert.ok(log.includes('camera.request {"permissions":["camera"]}'));
  assert.ok(log.some((l) => l.startsWith('takePhoto') && l.includes('"saveToGallery":false')));
  assert.ok(photo);
  assert.equal(photo.mimeType, 'image/jpeg');
  assert.equal(photo.name, 'camera-capture.jpg');
  assert.equal(photo.size, JPEG_BYTES.byteLength);
  assert.deepEqual(await photo.bytes(), JPEG_BYTES);

  setPhoto(new Error('User cancelled photos app'));
  assert.equal(await platform.capturePhoto!(), null);
  setPhoto({ webPath: 'capacitor://localhost/_capacitor_file_/rota.pdf', metadata: { format: 'png' } });
  await rejectsWithCode(platform.capturePhoto!(), 'unsupported_type');
  setCamera('denied');
  await rejectsWithCode(platform.capturePhoto!(), 'permission_denied');
});

test('capturePhoto is absent without a camera plugin', () => {
  const base = setup().plugins;
  const { camera: _camera, ...rest } = base;
  assert.equal(createCapacitorPlatform(rest).capturePhoto, undefined);
  assert.equal(PNG_BYTES.length > 0, true);
});

test('isCancellation recognises plugin cancellation errors only', () => {
  assert.equal(isCancellation(new Error('User cancelled photos app')), true);
  assert.equal(isCancellation({ code: 'CANCELED' }), true);
  assert.equal(isCancellation(new Error('Permission denied')), false);
  assert.equal(isCancellation('cancel'), false);
});
