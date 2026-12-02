import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createWebPlatform,
  GENERIC_NOTIFICATION_BODY,
  GENERIC_NOTIFICATION_TITLE,
  type FileInputLike,
  type FileLike,
  type WebEnvironment,
} from '@synclife/platform';
import { FakeTimers, PDF_BYTES, PNG_BYTES, rejectsWithCode, SYNTHETIC_TOKEN } from './helpers';

class FakeInput implements FileInputLike {
  accept = '';
  files: FileLike[] | null = null;
  attributes = new Map<string, string>();
  listeners = new Map<string, () => void>();
  removed = false;
  clicked = false;
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  addEventListener(type: 'change' | 'cancel', listener: () => void) {
    this.listeners.set(type, listener);
  }
  click() {
    this.clicked = true;
  }
  remove() {
    this.removed = true;
  }
  choose(file: FileLike) {
    this.files = [file];
    this.listeners.get('change')?.();
  }
  cancel() {
    this.listeners.get('cancel')?.();
  }
}

const fakeFile = (name: string, type: string, bytes: Uint8Array): FileLike => ({
  name,
  type,
  size: bytes.byteLength,
  arrayBuffer: async () => bytes.slice().buffer,
});

function setup(options: { capture?: boolean; permission?: string; noNotifications?: boolean } = {}) {
  const inputs: FakeInput[] = [];
  const shown: { title: string; body: string; tag: string }[] = [];
  const timers = new FakeTimers(Date.parse('2026-12-01T10:30:00Z'));
  let permission = options.permission ?? 'default';
  const env: WebEnvironment = {
    createFileInput: () => {
      const input = new FakeInput();
      inputs.push(input);
      return input;
    },
    supportsCapture: options.capture ?? false,
    timers,
  };
  if (!options.noNotifications) {
    env.notifications = {
      get permission() {
        return permission;
      },
      requestPermission: async () => {
        permission = 'granted';
        return permission;
      },
      show: (title, o) => shown.push({ title, ...o }),
    };
  }
  return { platform: createWebPlatform({ env, maxFileBytes: 1024 }), inputs, shown, timers };
}

/** Waits for the picker to create its input (pickFile validates first, asynchronously). */
async function nextInput(inputs: FakeInput[], index = 0): Promise<FakeInput> {
  for (let i = 0; i < 10 && !inputs[index]; i++) await Promise.resolve();
  const input = inputs[index];
  assert.ok(input, 'file input was created');
  return input;
}

test('pickFile uses a hidden input with normalised accept filters and returns a PickedFile', async () => {
  const { platform, inputs } = setup();
  assert.equal(platform.kind, 'web');
  const pending = platform.pickFile({ accept: ['image/png', '.pdf'] });
  const input = await nextInput(inputs);
  assert.equal(input.accept, 'application/pdf,image/png');
  assert.equal(input.attributes.has('capture'), false);
  assert.ok(input.clicked);
  input.choose(fakeFile('rota-week.pdf', 'application/pdf', PDF_BYTES));
  const file = await pending;
  assert.ok(file);
  assert.equal(file.name, 'rota-week.pdf');
  assert.equal(file.mimeType, 'application/pdf');
  assert.equal(file.size, PDF_BYTES.byteLength);
  assert.deepEqual(await file.bytes(), PDF_BYTES);
  assert.ok(input.removed, 'input removed from the DOM after use');
});

test('pickFile resolves null when the user cancels', async () => {
  const { platform, inputs } = setup();
  const pending = platform.pickFile({ accept: ['image/*'] });
  (await nextInput(inputs)).cancel();
  assert.equal(await pending, null);
});

test('a second pick supersedes an unfinished one', async () => {
  const { platform, inputs } = setup();
  const first = platform.pickFile({ accept: ['image/*'] });
  await nextInput(inputs, 0);
  const second = platform.pickFile({ accept: ['image/*'] });
  assert.equal(await first, null);
  (await nextInput(inputs, 1)).choose(fakeFile('a.png', 'image/png', PNG_BYTES));
  assert.equal((await second)?.mimeType, 'image/png');
});

test('pickFile enforces type, size and content checks', async () => {
  const { platform, inputs } = setup();
  let pending = platform.pickFile({ accept: ['image/*'] });
  (await nextInput(inputs, 0)).choose(fakeFile('notes.pdf', 'application/pdf', PDF_BYTES));
  await rejectsWithCode(pending, 'unsupported_type');

  pending = platform.pickFile({ accept: ['image/*'] });
  (await nextInput(inputs, 1)).choose(fakeFile('huge.png', 'image/png', new Uint8Array(2048)));
  await rejectsWithCode(pending, 'file_too_large');

  pending = platform.pickFile({ accept: ['image/*'] });
  (await nextInput(inputs, 2)).choose(fakeFile('renamed.png', 'image/png', PDF_BYTES));
  const file = await pending;
  await rejectsWithCode(file!.bytes(), 'unsupported_type');

  await rejectsWithCode(platform.pickFile({ accept: ['text/html'] }), 'unsupported_type');
});

test('capturePhoto exists only where capture is supported and requests the rear camera', async () => {
  assert.equal(setup().platform.capturePhoto, undefined);
  const { platform, inputs } = setup({ capture: true });
  assert.equal(typeof platform.capturePhoto, 'function');
  const pending = platform.capturePhoto!();
  const input = await nextInput(inputs);
  assert.equal(input.attributes.get('capture'), 'environment');
  assert.ok(input.accept.split(',').every((m) => m.startsWith('image/')));
  input.choose(fakeFile('IMG_0001.jpg', 'image/png', PNG_BYTES)); // mismatched type
  await rejectsWithCode(pending, 'unsupported_type');
});

test('without a DOM the web adapter degrades safely', async () => {
  const platform = createWebPlatform();
  await rejectsWithCode(platform.pickFile({ accept: ['image/*'] }), 'unavailable');
  assert.equal(platform.capturePhoto, undefined);
  assert.equal(await platform.notifications.permission(), 'denied');
  assert.equal(await platform.notifications.requestPermission(), 'denied');
});

test('notification permission states map to the contract', async () => {
  const { platform } = setup();
  assert.equal(await platform.notifications.permission(), 'prompt');
  assert.equal(await platform.notifications.requestPermission(), 'granted');
  assert.equal(await platform.notifications.permission(), 'granted');
  const denied = setup({ permission: 'denied' }).platform;
  assert.equal(await denied.notifications.permission(), 'denied');
  assert.equal(await denied.notifications.requestPermission(), 'denied');
});

test('hide-details notifications show only the generic message', async () => {
  const { platform, shown, timers } = setup({ permission: 'granted' });
  await platform.notifications.schedule({
    id: 'n1',
    title: 'Synthetic night shift',
    body: 'Ward 9 at 19:30',
    at: '2026-12-01T11:00:00Z',
    privacy: 'hide-details',
  });
  await platform.notifications.schedule({
    id: 'n2',
    title: 'Family dinner',
    body: 'Synthetic event',
    at: '2026-12-01T11:00:00Z',
    privacy: 'show',
  });
  await platform.notifications.schedule({ id: 'n3', title: 't', body: 'b', at: '2026-12-01T11:00:00Z', privacy: 'show' });
  await platform.notifications.cancel('n3');
  timers.advance(29 * 60 * 1000);
  assert.equal(shown.length, 0);
  timers.advance(60 * 1000);
  assert.deepEqual(shown, [
    { title: GENERIC_NOTIFICATION_TITLE, body: GENERIC_NOTIFICATION_BODY, tag: 'n1' },
    { title: 'Family dinner', body: 'Synthetic event', tag: 'n2' },
  ]);
  assert.ok(!JSON.stringify(shown[0]).includes('Ward'));
});

test('scheduling requires permission and valid input', async () => {
  const n = { id: 'n1', title: 'T', body: 'B', at: '2026-12-01T11:00:00Z', privacy: 'show' as const };
  await rejectsWithCode(setup().platform.notifications.schedule(n), 'permission_denied');
  await rejectsWithCode(setup({ noNotifications: true }).platform.notifications.schedule(n), 'unavailable');
  const { platform } = setup({ permission: 'granted' });
  await rejectsWithCode(platform.notifications.schedule({ ...n, at: '2026-11-30T09:00:00Z' }), 'invalid_argument');
  await rejectsWithCode(platform.notifications.schedule({ ...n, privacy: 'loud' as never }), 'invalid_argument');
  await rejectsWithCode(platform.notifications.cancel('../x'), 'invalid_argument');
});

test('web secure storage is memory-only and never touches persistent browser storage', async () => {
  const touched: string[] = [];
  const trap = (name: string) =>
    new Proxy(
      {},
      {
        get(_t, prop) {
          touched.push(`${name}.${String(prop)}`);
          return () => undefined;
        },
        set(_t, prop) {
          touched.push(`${name}.${String(prop)}=`);
          return true;
        },
      },
    );
  const g = globalThis as Record<string, unknown>;
  const names = ['localStorage', 'sessionStorage', 'indexedDB', 'caches', 'document'];
  const saved = names.map((n) => [n, Object.getOwnPropertyDescriptor(g, n)] as const);
  for (const n of names) Object.defineProperty(g, n, { value: trap(n), configurable: true, writable: true });
  try {
    const { platform } = setup();
    const storage = platform.secureStorage;
    await storage.set('auth.session', SYNTHETIC_TOKEN);
    assert.equal(await storage.get('auth.session'), SYNTHETIC_TOKEN);
    await storage.delete('auth.session');
    assert.equal(await storage.get('auth.session'), null);
    await storage.set('auth.refresh', SYNTHETIC_TOKEN);
    await storage.clear();
    assert.equal(await storage.get('auth.refresh'), null);
  } finally {
    for (const [n, d] of saved) {
      if (d) Object.defineProperty(g, n, d);
      else delete g[n];
    }
  }
  assert.deepEqual(touched, []);
});

test('secure storage instances are isolated and validate keys and values', async () => {
  const a = setup().platform.secureStorage;
  const b = setup().platform.secureStorage;
  await a.set('k', 'v');
  assert.equal(await b.get('k'), null);
  await rejectsWithCode(a.set('bad key', 'v'), 'invalid_argument');
  await rejectsWithCode(a.set('k', 'x'.repeat(40_000)), 'invalid_argument');
  await rejectsWithCode(a.get('../k'), 'invalid_argument');
});

test('platform source never references script-readable web storage or logs; IndexedDB only in the encrypted store', async () => {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
  const forbidden = /\b(localStorage|sessionStorage|document\.cookie|caches\.open|console\.)/;
  for (const file of await readdir(dir)) {
    const source = await readFile(path.join(dir, file), 'utf8');
    const code = source
      .split('\n')
      .filter((line) => !line.trim().startsWith('//') && !line.trim().startsWith('*'))
      .join('\n');
    assert.doesNotMatch(code, forbidden, file);
    // ADR-020: IndexedDB holds non-extractable CryptoKeys and AES-GCM ciphertext, and only in this module.
    if (file !== 'web-secure-storage.ts') assert.doesNotMatch(code, /\bindexedDB\b|\bIDBDatabase\b/, file);
  }
});
