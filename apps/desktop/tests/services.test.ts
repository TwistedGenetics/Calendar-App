import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GENERIC_NOTIFICATION_BODY, GENERIC_NOTIFICATION_TITLE, normalizeAccept, type TimerApi } from '@synclife/platform';
import type { NativeNotificationLike, SafeStorageLike } from '../src/electron-api';
import { buildOpenDialogOptions, pickFileWithDialog, type FileDialogDeps } from '../src/file-dialog';
import { createNotificationCenter } from '../src/notification-center';
import { createEncryptedStore, MAX_SECURE_ENTRIES, type SecureStoreFs } from '../src/secure-store';

const TOKEN = 'synthetic-session-token-not-real';

/** Reversible fake: prefix + byte rotation, so plaintext never appears in "ciphertext". */
function fakeSafeStorage(available = true): SafeStorageLike & { encrypted: number } {
  const fake = {
    encrypted: 0,
    isEncryptionAvailable: () => available,
    encryptString: (plain: string) => {
      fake.encrypted++;
      return Buffer.concat([Buffer.from('v10'), Buffer.from(Buffer.from(plain, 'utf8').map((b) => (b + 13) % 256))]);
    },
    decryptString: (enc: Buffer) => {
      if (enc.subarray(0, 3).toString() !== 'v10') throw new Error('bad ciphertext');
      return Buffer.from(enc.subarray(3).map((b) => (b + 243) % 256)).toString('utf8');
    },
  };
  return fake;
}

function memoryFs() {
  const files = new Map<string, { data: string; mode: number }>();
  const ops: string[] = [];
  const fs: SecureStoreFs = {
    readFile: async (p) => {
      const f = files.get(p);
      if (!f) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return f.data;
    },
    writeFile: async (p, data, { mode }) => {
      ops.push(`write ${p}`);
      files.set(p, { data, mode });
    },
    rename: async (from, to) => {
      ops.push(`rename ${from} -> ${to}`);
      const f = files.get(from)!;
      files.delete(from);
      files.set(to, f);
    },
    unlink: async (p) => {
      if (!files.delete(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
  };
  return { fs, files, ops };
}

const FILE = '/userData/secure-storage.json';

test('encrypted store round-trips without writing plaintext, atomically, owner-only', async () => {
  const { fs, files, ops } = memoryFs();
  const safe = fakeSafeStorage();
  const store = createEncryptedStore({ filePath: FILE, safeStorage: safe, fs });
  await store.set('auth.session', TOKEN);
  assert.equal(await store.get('auth.session'), TOKEN);
  const onDisk = files.get(FILE)!;
  assert.equal(onDisk.mode, 0o600);
  assert.ok(!onDisk.data.includes(TOKEN), 'no plaintext on disk');
  assert.ok(!onDisk.data.includes(Buffer.from(TOKEN).toString('base64')));
  assert.match(ops[0]!, /^write \/userData\/secure-storage\.json\.\d+\.1\.tmp$/);
  assert.match(ops[1]!, /^rename .*\.tmp -> \/userData\/secure-storage\.json$/);
  assert.equal([...files.keys()].length, 1, 'no temp files left');
  await store.delete('auth.session');
  assert.equal(await store.get('auth.session'), null);
  await store.set('a', '1');
  await store.clear();
  assert.equal(files.size, 0);
  await store.clear(); // idempotent
});

test('encrypted store serialises concurrent writes', async () => {
  const { fs } = memoryFs();
  const store = createEncryptedStore({ filePath: FILE, safeStorage: fakeSafeStorage(), fs });
  await Promise.all(Array.from({ length: 20 }, (_, i) => store.set(`k${i}`, `v${i}`)));
  for (let i = 0; i < 20; i++) assert.equal(await store.get(`k${i}`), `v${i}`);
});

test('encrypted store refuses to store without real encryption', async () => {
  const { fs, files } = memoryFs();
  const off = createEncryptedStore({ filePath: FILE, safeStorage: fakeSafeStorage(false), fs });
  await assert.rejects(off.set('k', TOKEN), { code: 'storage_unavailable' });
  const basic = createEncryptedStore({ filePath: FILE, safeStorage: fakeSafeStorage(), fs, storageBackend: () => 'basic_text' });
  await assert.rejects(basic.set('k', TOKEN), { code: 'storage_unavailable' });
  await assert.rejects(basic.get('k'), { code: 'storage_unavailable' });
  assert.equal(files.size, 0);
});

test('encrypted store tolerates corrupt files and undecryptable entries, and bounds entry count', async () => {
  const { fs, files } = memoryFs();
  const store = createEncryptedStore({ filePath: FILE, safeStorage: fakeSafeStorage(), fs });
  files.set(FILE, { data: '{not json', mode: 0o600 });
  assert.equal(await store.get('k'), null);
  files.set(FILE, { data: JSON.stringify({ v: 1, entries: { k: Buffer.from('garbage').toString('base64') } }), mode: 0o600 });
  assert.equal(await store.get('k'), null);
  for (let i = 0; i < MAX_SECURE_ENTRIES - 1; i++) await store.set(`k${i}`, 'v');
  await assert.rejects(store.set('one-too-many', 'v'), { code: 'storage_unavailable' });
  await store.set('k0', 'updated'); // replacing an existing key is fine
});

test('encrypted store reports write failures without leaking and cleans temp files', async () => {
  const { fs, files } = memoryFs();
  const failing: SecureStoreFs = {
    ...fs,
    rename: async () => {
      throw new Error(`EACCES writing ${TOKEN}`);
    },
  };
  const store = createEncryptedStore({ filePath: FILE, safeStorage: fakeSafeStorage(), fs: failing });
  await assert.rejects(store.set('k', TOKEN), (e: Error & { code?: string }) => {
    assert.equal(e.code, 'storage_unavailable');
    assert.ok(!e.message.includes(TOKEN));
    return true;
  });
  assert.equal(files.size, 0);
});

class Timers implements TimerApi {
  t = Date.parse('2026-12-01T10:30:00Z');
  queue: { at: number; cb: () => void; h: number }[] = [];
  n = 0;
  now = () => this.t;
  setTimer = (cb: () => void, ms: number) => {
    const h = ++this.n;
    this.queue.push({ at: this.t + ms, cb, h });
    return h;
  };
  clearTimer = (h: unknown) => {
    this.queue = this.queue.filter((q) => q.h !== h);
  };
  advance(ms: number) {
    this.t += ms;
    const due = this.queue.filter((q) => q.at <= this.t);
    this.queue = this.queue.filter((q) => q.at > this.t);
    due.forEach((q) => q.cb());
  }
}

test('notification center re-applies privacy and shows native notifications on time', () => {
  const timers = new Timers();
  const shown: { title: string; body: string }[] = [];
  let clicked = 0;
  const center = createNotificationCenter({
    isSupported: () => true,
    create: (content) => {
      const listeners = new Map<string, () => void>();
      const n: NativeNotificationLike = {
        show: () => void shown.push(content),
        on: (event, l) => listeners.set(event, l),
      };
      queueMicrotask(() => listeners.get('click')?.());
      return n;
    },
    timers,
    onClick: () => clicked++,
  });
  assert.equal(center.permission(), 'granted');
  center.schedule({ id: 'a', title: 'Synthetic shift', body: 'Ward 1', at: '2026-12-01T11:00:00Z', privacy: 'hide-details' });
  center.schedule({ id: 'b', title: 'Family', body: 'Dinner', at: '2026-12-01T11:00:00Z', privacy: 'show' });
  center.schedule({ id: 'c', title: 'x', body: 'y', at: '2026-12-01T11:00:00Z', privacy: 'show' });
  center.cancel('c');
  assert.deepEqual(center.pendingIds(), ['a', 'b']);
  timers.advance(30 * 60 * 1000);
  assert.deepEqual(shown, [
    { title: GENERIC_NOTIFICATION_TITLE, body: GENERIC_NOTIFICATION_BODY },
    { title: 'Family', body: 'Dinner' },
  ]);
  return Promise.resolve().then(() => assert.equal(clicked, 2));
});

test('notification center reports denied when unsupported', () => {
  const center = createNotificationCenter({ isSupported: () => false, create: () => assert.fail('never'), timers: new Timers() });
  assert.equal(center.permission(), 'denied');
  assert.equal(center.requestPermission(), 'denied');
});

const PDF = new TextEncoder().encode('%PDF-1.7 synthetic');
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

function dialogDeps(filePath: string | null, bytes: Uint8Array, opts: { isFile?: boolean; size?: number } = {}): FileDialogDeps & { reads: number } {
  const deps = {
    reads: 0,
    showOpenDialog: async () => ({ canceled: filePath === null, filePaths: filePath ? [filePath] : [] }),
    stat: async () => ({ size: opts.size ?? bytes.byteLength, isFile: () => opts.isFile ?? true }),
    readFile: async () => {
      deps.reads++;
      return bytes;
    },
    maxBytes: 1024,
  };
  return deps;
}

test('dialog filters come from the accept list', () => {
  const o = buildOpenDialogOptions(normalizeAccept(['application/pdf', 'image/png']));
  assert.deepEqual(o.properties, ['openFile']);
  assert.deepEqual(o.filters, [{ name: 'Supported files', extensions: ['pdf', 'png'] }]);
});

test('pickFileWithDialog returns checked bytes, or null on cancel', async () => {
  const accept = normalizeAccept(['application/pdf', 'image/*']);
  const file = await pickFileWithDialog(dialogDeps('/Users/someone/Desktop/rota.pdf', PDF), accept);
  assert.deepEqual(file, { name: 'rota.pdf', mimeType: 'application/pdf', size: PDF.byteLength, data: PDF });
  assert.equal(await pickFileWithDialog(dialogDeps(null, PDF), accept), null);
});

test('pickFileWithDialog rejects wrong types, renamed content, directories and large files', async () => {
  const accept = normalizeAccept(['image/*']);
  await assert.rejects(pickFileWithDialog(dialogDeps('/tmp/rota.pdf', PDF), accept), { code: 'unsupported_type' });
  await assert.rejects(pickFileWithDialog(dialogDeps('/tmp/fake.png', PDF), accept), { code: 'unsupported_type' });
  await assert.rejects(pickFileWithDialog(dialogDeps('/tmp/dir.png', PNG, { isFile: false }), accept), { code: 'unsupported_type' });
  const big = dialogDeps('/tmp/big.png', PNG, { size: 5000 });
  await assert.rejects(pickFileWithDialog(big, accept), { code: 'file_too_large' });
  assert.equal(big.reads, 0, 'oversize files are never read');
  await assert.rejects(pickFileWithDialog(dialogDeps('/tmp/grew.png', new Uint8Array(2048), { size: 10 }), accept), {
    code: 'file_too_large',
  });
});

test('SecureStorage conformance through the real desktop path: preload bridge -> IPC -> encrypted store', async () => {
  const { createElectronPlatform } = await import('@synclife/platform');
  const { createIpcHandlers, registerIpcHandlers } = await import('../src/ipc');
  const { createPreloadBridge } = await import('../src/preload-bridge');
  const { checkSecureStorageConformance, syntheticSession } = await import('../../../packages/platform/tests/secure-storage-conformance');
  const { fs, files } = memoryFs();
  const secureStore = createEncryptedStore({ filePath: FILE, safeStorage: fakeSafeStorage(), fs });
  const handlers = createIpcHandlers(
    {
      pickFile: async () => null,
      secureStore,
      notifications: { permission: () => 'granted', requestPermission: () => 'granted', schedule: () => undefined, cancel: () => undefined },
    },
    () => true,
  );
  const byChannel = new Map<string, (event: never, ...args: unknown[]) => unknown>();
  registerIpcHandlers({ handle: (channel, handler) => void byChannel.set(channel, handler as never) }, handlers);
  const bridge = createPreloadBridge(
    { invoke: async (channel, ...args) => structuredClone(await byChannel.get(channel)!({} as never, ...structuredClone(args))) },
    'os',
  );
  const storage = createElectronPlatform(bridge).secureStorage;
  assert.equal(storage.protection, 'os');
  await checkSecureStorageConformance(storage, 'desktop');
  await storage.set('sync.session', syntheticSession());
  const onDisk = files.get(FILE)?.data ?? '';
  assert.ok(onDisk.length > 0 && !onDisk.includes('accessToken'), 'only ciphertext reaches the disk');
});
