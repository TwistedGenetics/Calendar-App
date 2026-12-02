import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LocalNotification } from '@synclife/contracts';
import { createElectronPlatform, GENERIC_NOTIFICATION_TITLE, type BridgeFile } from '@synclife/platform';
import type { IpcMainInvokeEventLike } from '../src/electron-api';
import { createIpcHandlers, IPC_CHANNELS, registerIpcHandlers, senderInfo, type DesktopServices, type IpcHandler } from '../src/ipc';
import { createPreloadBridge } from '../src/preload-bridge';
import { isTrustedIpcSender } from '../src/security/policies';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
const TOKEN = 'synthetic-session-token-not-real';

function fakeServices() {
  const calls: string[] = [];
  const store = new Map<string, string>();
  const scheduled: LocalNotification[] = [];
  let file: BridgeFile | null = { name: 'scan.png', mimeType: 'image/png', size: PNG.byteLength, data: PNG };
  const services: DesktopServices = {
    pickFile: async (accept) => {
      calls.push(`pickFile ${accept.join(',')}`);
      return file;
    },
    secureStore: {
      get: async (k) => store.get(k) ?? null,
      set: async (k, v) => void store.set(k, v),
      delete: async (k) => void store.delete(k),
      clear: async () => store.clear(),
    },
    notifications: {
      permission: () => 'granted',
      requestPermission: () => 'granted',
      schedule: (n) => void scheduled.push(n),
      cancel: (id) => void calls.push(`cancel ${id}`),
    },
  };
  return { services, calls, store, scheduled, setFile: (f: BridgeFile | null) => (file = f) };
}

const topFrame = (url: string) => ({ url, parent: null });
const appEvent = (id = 1): IpcMainInvokeEventLike => ({ sender: { id }, senderFrame: topFrame('app://synclife/index.html') });

function wire(trustedIds = new Set([1])) {
  const fake = fakeServices();
  const handlers = createIpcHandlers(fake.services, (e) => isTrustedIpcSender(senderInfo(e), trustedIds));
  return { ...fake, handlers };
}

test('registerIpcHandlers registers exactly the fixed channel set', () => {
  const registered: string[] = [];
  registerIpcHandlers({ handle: (channel) => void registered.push(channel) }, wire().handlers);
  assert.deepEqual(registered.sort(), Object.values(IPC_CHANNELS).sort());
  assert.ok(registered.every((c) => c.startsWith('synclife:')));
});

test('handlers reject untrusted senders before doing anything', async () => {
  const { handlers, store } = wire();
  const events: IpcMainInvokeEventLike[] = [
    appEvent(2),
    { sender: { id: 1 }, senderFrame: { url: 'app://synclife/index.html', parent: topFrame('app://synclife/index.html') } },
    { sender: { id: 1 }, senderFrame: topFrame('https://evil.example.test/') },
    { sender: { id: 1 }, senderFrame: null },
  ];
  for (const event of events) {
    const result = await handlers.secureSet(event, 'auth.session', TOKEN);
    assert.deepEqual(result, { ok: false, error: { code: 'permission_denied', message: 'Untrusted sender' } });
  }
  assert.equal(store.size, 0);
});

test('handlers validate argument count and every argument', async () => {
  const { handlers, store, scheduled } = wire();
  const e = appEvent();
  const invalid = async (h: IpcHandler, ...args: unknown[]) => {
    const r = await h(e, ...args);
    assert.equal(r.ok, false, JSON.stringify(args));
    assert.ok(!r.ok && r.error.code !== 'internal');
  };
  await invalid(handlers.secureSet, 'k');
  await invalid(handlers.secureSet, 'k', 'v', 'extra');
  await invalid(handlers.secureSet, '../../k', 'v');
  await invalid(handlers.secureSet, 'k', { toString: () => 'v' });
  await invalid(handlers.secureSet, 'k', 'x'.repeat(50_000));
  await invalid(handlers.secureGet, 42);
  await invalid(handlers.secureClear, 'everything');
  await invalid(handlers.pickFile, ['*/*']);
  await invalid(handlers.pickFile, 'image/*');
  await invalid(handlers.scheduleNotification, { id: 'n', title: 'T', body: 'B', at: 'tomorrow', privacy: 'show' });
  await invalid(handlers.cancelNotification, '');
  assert.equal(store.size, 0);
  assert.equal(scheduled.length, 0);
});

test('handlers strip smuggled fields from notifications', async () => {
  const { handlers, scheduled } = wire();
  const r = await handlers.scheduleNotification(appEvent(), {
    id: 'n1',
    title: 'T',
    body: 'B',
    at: '2026-12-02T09:00:00Z',
    privacy: 'show',
    __proto__: { polluted: true },
    html: '<img src=x>',
  });
  assert.deepEqual(r, { ok: true, value: null });
  assert.deepEqual(Object.keys(scheduled[0]!).sort(), ['at', 'body', 'id', 'privacy', 'title']);
});

test('service errors are returned as envelopes without leaking messages', async () => {
  const fake = fakeServices();
  fake.services.secureStore.get = async () => {
    throw new Error(`keychain blew up near ${TOKEN}`);
  };
  const handlers = createIpcHandlers(fake.services, () => true);
  const r = await handlers.secureGet(appEvent(), 'auth.session');
  assert.equal(r.ok, false);
  assert.ok(!JSON.stringify(r).includes(TOKEN));
});

test('end to end: renderer adapter -> preload bridge -> IPC handlers -> services', async () => {
  const { handlers, store, scheduled, calls, setFile } = wire();
  const byChannel = new Map<string, IpcHandler>(
    (Object.keys(IPC_CHANNELS) as (keyof typeof IPC_CHANNELS)[]).map((k) => [IPC_CHANNELS[k], handlers[k]]),
  );
  const invoked: unknown[][] = [];
  const ipcRenderer = {
    invoke: async (channel: string, ...args: unknown[]) => {
      invoked.push([channel, ...args]);
      // Simulate structured clone across the process boundary.
      return structuredClone(await byChannel.get(channel)!(appEvent(), ...structuredClone(args)));
    },
  };
  const platform = createElectronPlatform(createPreloadBridge(ipcRenderer, 'os'));
  assert.equal(platform.secureStorage.protection, 'os');

  await platform.secureStorage.set('auth.session', TOKEN);
  assert.equal(store.get('auth.session'), TOKEN);
  assert.equal(await platform.secureStorage.get('auth.session'), TOKEN);
  await platform.secureStorage.clear();
  assert.equal(await platform.secureStorage.get('auth.session'), null);

  const file = await platform.pickFile({ accept: ['image/*'] });
  assert.ok(calls[0]!.startsWith('pickFile image/'));
  assert.deepEqual(await file!.bytes(), PNG);
  setFile(null);
  assert.equal(await platform.pickFile({ accept: ['image/*'] }), null);

  await platform.notifications.schedule({
    id: 'shift-9',
    title: 'Synthetic night shift',
    body: 'Ward 3 at 19:00',
    at: '2026-12-02T18:00:00Z',
    privacy: 'hide-details',
  });
  assert.equal(scheduled[0]!.title, GENERIC_NOTIFICATION_TITLE);
  assert.ok(!JSON.stringify(invoked).includes('Ward 3'), 'hidden details never crossed IPC');
  assert.equal(await platform.notifications.permission(), 'granted');

  // Invalid input is stopped in the preload and never reaches ipcRenderer.
  const before = invoked.length;
  await assert.rejects(platform.secureStorage.set('bad key', 'x'));
  const bridge = createPreloadBridge(ipcRenderer, 'os');
  assert.equal((await bridge.secureSet('bad key' as string, 'x')).ok, false);
  assert.equal(invoked.length, before);

  // Without OS encryption (protection 'memory'), secrets stay in the renderer and never cross IPC.
  const memoryPlatform = createElectronPlatform(createPreloadBridge(ipcRenderer, 'memory'));
  assert.equal(memoryPlatform.secureStorage.protection, 'memory');
  const sent = invoked.length;
  await memoryPlatform.secureStorage.set('auth.session', TOKEN);
  assert.equal(await memoryPlatform.secureStorage.get('auth.session'), TOKEN);
  assert.equal(invoked.length, sent, 'nothing sent to the main process');
});

test('preload bridge is frozen, exposes no generic invoke and survives IPC failures', async () => {
  const bridge = createPreloadBridge({
    invoke: async () => {
      throw new Error('Error invoking remote method: secret');
    },
  });
  assert.ok(Object.isFrozen(bridge));
  assert.deepEqual(Object.keys(bridge).sort(), [
    'cancelNotification',
    'notificationPermission',
    'pickFile',
    'requestNotificationPermission',
    'scheduleNotification',
    'secureClear',
    'secureDelete',
    'secureGet',
    'secureProtection',
    'secureSet',
    'version',
  ]);
  assert.equal(bridge.secureProtection, 'memory', 'no flag from main: memory');
  const r = await bridge.secureGet('auth.session');
  assert.deepEqual(r, { ok: false, error: { code: 'internal', message: 'Desktop bridge call failed' } });
  const weird = createPreloadBridge({ invoke: async () => ({ ok: true }) });
  assert.equal((await weird.secureClear()).ok, false);
});
