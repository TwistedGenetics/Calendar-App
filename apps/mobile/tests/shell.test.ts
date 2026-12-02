// Mobile shell (sprint 4): CSP (ISS-053), the web folder Capacitor loads, Keychain/Keystore
// storage through the bridge (ISS-058) and the v0.3 OCR boundary of the native engines.
// Chrome checks of the built folder: scripts/verify-mobile.ts. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDefaultPlatform, getNativeSecureStorage, NATIVE_SECURE_STORAGE_GLOBAL, parseOcrMeta } from '@synclife/platform';
import config from '../capacitor.config';
import { appOriginsFromConfig, buildMobileCsp, DEFAULT_APP_ORIGINS } from '../src/csp';
import { createBridgeSecureStorage, NATIVE_KEY_PREFIX, registerNativeSecureStorage } from '../src/native-storage-entry';
import { createMlKitOcrEngine, createVisionOcrEngine, DEFAULT_UNREPORTED_CONFIDENCE, type OcrScratchFiles } from '../src/ocr';
import { buildMobileWeb, NATIVE_SHELL_SCRIPT_TAG, transformMobileIndexHtml } from '../scripts/build-web';
import { checkSecureStorageConformance } from '../../../packages/platform/tests/secure-storage-conformance';

const directive = (csp: string, name: string) => csp.split('; ').find((d) => d.startsWith(`${name} `))?.split(' ').slice(1) ?? [];

test('mobile CSP: as strict as the PWA; app origins explicit; wasm only with OCR; build-time server in connect-src only', () => {
  const strict = buildMobileCsp();
  const ocr = buildMobileCsp({ ocr: true, connectSrc: ['https://sync.example.test'] });
  assert.deepEqual(directive(strict, 'default-src'), ["'none'"]);
  assert.deepEqual(directive(strict, 'script-src'), ["'self'", 'capacitor://localhost']);
  assert.deepEqual(directive(ocr, 'script-src'), ["'self'", 'capacitor://localhost', "'wasm-unsafe-eval'"]);
  assert.deepEqual(directive(ocr, 'worker-src'), ["'self'", 'capacitor://localhost']);
  assert.deepEqual(directive(ocr, 'connect-src'), ["'self'", 'capacitor://localhost', 'https://localhost', 'https://sync.example.test']);
  for (const name of ['object-src', 'frame-src', 'child-src', 'media-src', 'base-uri', 'form-action', 'manifest-src']) assert.deepEqual(directive(ocr, name), ["'none'"], name);
  for (const csp of [strict, ocr]) {
    assert.doesNotMatch(csp, /'unsafe-eval'|'unsafe-inline'|\*|http:|sha256-|nonce-/);
    assert.ok(!directive(csp, 'script-src').includes('https://sync.example.test'), 'the server is never a script source');
  }
  for (const bad of ['http://sync.example.test', 'https://*.example.test', "https://x.test; script-src 'unsafe-inline'", 'https://x.test/path']) {
    assert.throws(() => buildMobileCsp({ connectSrc: [bad] }), Error, bad);
  }
});

test('app origins come from capacitor.config.ts (default hostname localhost, https on Android)', () => {
  assert.deepEqual(appOriginsFromConfig(config), DEFAULT_APP_ORIGINS);
  assert.deepEqual(appOriginsFromConfig({ server: { hostname: 'app.example.test' } }), { ios: 'capacitor://app.example.test', android: 'https://app.example.test' });
  assert.throws(() => appOriginsFromConfig({ server: { androidScheme: 'http' } }), /https/);
  assert.throws(() => appOriginsFromConfig({ server: { hostname: 'bad host' } }));
});

async function fakeUi(dir: string): Promise<string> {
  const ui = path.join(dir, 'ui');
  await mkdir(ui);
  await writeFile(path.join(ui, 'index.html'), '<!doctype html><html><head>\n    <meta charset="utf-8" />\n    <link rel="stylesheet" href="./app.css" />\n  </head><body><div id="root"></div>\n    <script defer src="./app.js"></script>\n  </body></html>');
  await writeFile(path.join(ui, 'app.js'), '/* synthetic UI bundle */');
  await writeFile(path.join(ui, 'app.css'), ':root{}');
  return ui;
}

test('mobile web build: UI bundle byte for byte; CSP right after <meta charset>; native-shell.js before app.js; OCR fallback by default', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'synclife-mobile-web-'));
  try {
    const out = await buildMobileWeb({ uiDist: await fakeUi(tmp), outDir: path.join(tmp, 'web'), connectSrc: ['https://sync.example.test'], quiet: true });
    assert.equal(await readFile(path.join(out.outDir, 'app.js'), 'utf8'), '/* synthetic UI bundle */');
    const html = await readFile(path.join(out.outDir, 'index.html'), 'utf8');
    const charset = html.indexOf('<meta charset="utf-8" />');
    const csp = html.indexOf('http-equiv="Content-Security-Policy"');
    assert.ok(charset > 0 && csp > charset && csp < html.indexOf('<link') && csp < html.indexOf('<script'), 'policy after charset, before every resource');
    assert.ok(html.includes(`content="${out.csp.replace(/'/g, "'")}"`));
    assert.deepEqual(parseOcrMeta(html.match(/<meta name="synclife-ocr" content="([^"]+)"/)?.[1]), { version: 1, path: './ocr/', builds: ['simd'] });
    assert.ok(html.indexOf(NATIVE_SHELL_SCRIPT_TAG) > 0 && html.indexOf(NATIVE_SHELL_SCRIPT_TAG) < html.indexOf('./app.js'));
    assert.ok(out.files.includes('ocr/tesseract-core-simd-lstm.wasm') && out.files.includes('native-shell.js'));
    const script = await readFile(path.join(out.outDir, 'native-shell.js'), 'utf8');
    assert.ok(script.length < 30_000, `native-shell.js is ${script.length} bytes`);
    assert.doesNotMatch(script, /fetch\(|XMLHttpRequest|https?:\/\/|WebAssembly|console\.|indexedDB|localStorage/);
    assert.match(script, /synclifeNativeOcr/);
    assert.match(script, /synclifeNativeSecureStorage/);
    assert.throws(() => transformMobileIndexHtml(html, { csp: out.csp }), /already has shell tags/);
    assert.throws(() => transformMobileIndexHtml('<html><head></head></html>', { csp: out.csp }), /expected exactly one/);
    assert.throws(() => transformMobileIndexHtml(html.replace(/<meta http-equiv[^>]+>/, '').replace(NATIVE_SHELL_SCRIPT_TAG, '').replace(/<meta name="synclife-ocr"[^>]+>/, '').replace('<div id="root"></div>', '<script>x()</script>'), { csp: out.csp }), /allows none/);

    const strict = await buildMobileWeb({ uiDist: path.join(tmp, 'ui'), outDir: path.join(tmp, 'strict'), ocr: false, quiet: true });
    assert.equal(existsSync(path.join(strict.outDir, 'ocr')), false);
    assert.ok(!(await readFile(path.join(strict.outDir, 'index.html'), 'utf8')).includes('synclife-ocr'));
    assert.doesNotMatch(strict.csp, /wasm-unsafe-eval/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ Keychain / Keystore over the bridge

function storageBridge(platform: 'ios' | 'android' | 'web', methods = ['internalSetItem', 'internalGetItem', 'internalRemoveItem', 'internalClearItemsWithPrefix']) {
  const items = new Map<string, string>();
  const calls: { method: string; options: Record<string, unknown> }[] = [];
  const answers: Record<string, (o: Record<string, unknown>) => unknown> = {
    internalSetItem: (o) => void items.set(o.prefixedKey as string, o.data as string),
    internalGetItem: (o) => ({ data: items.has(o.prefixedKey as string) ? items.get(o.prefixedKey as string) : null }),
    internalRemoveItem: (o) => ({ success: items.delete(o.prefixedKey as string) }),
    internalClearItemsWithPrefix: (o) => {
      for (const k of [...items.keys()]) if (k.startsWith(o.prefix as string)) items.delete(k);
    },
  };
  const cap = {
    isNativePlatform: () => platform !== 'web',
    getPlatform: () => platform,
    PluginHeaders: [{ name: 'SecureStorage', methods: methods.map((name) => ({ name, rtype: 'promise' })) }],
    nativePromise: async (plugin: string, method: string, options: Record<string, unknown>) => {
      assert.equal(plugin, 'SecureStorage');
      calls.push({ method, options });
      return answers[method]!(options);
    },
  };
  return { cap, items, calls };
}

test('native store: registered only in the app with the plugin declared; frozen, once; createDefaultPlatform uses it', async () => {
  assert.deepEqual(registerNativeSecureStorage({}), { registered: false, reason: 'not-native' });
  assert.deepEqual(registerNativeSecureStorage({ Capacitor: storageBridge('web').cap }), { registered: false, reason: 'not-native' });
  assert.deepEqual(registerNativeSecureStorage({ Capacitor: storageBridge('ios', ['internalSetItem']).cap }), { registered: false, reason: 'plugin-missing' });
  const ios: Record<string, unknown> = { Capacitor: storageBridge('ios').cap };
  assert.deepEqual(registerNativeSecureStorage(ios), { registered: true, platform: 'ios', protection: 'hardware' });
  assert.deepEqual(registerNativeSecureStorage(ios), { registered: false, reason: 'already-registered' });
  assert.ok(Object.isFrozen(ios[NATIVE_SECURE_STORAGE_GLOBAL]));
  assert.throws(() => {
    ios[NATIVE_SECURE_STORAGE_GLOBAL] = { protection: 'hardware', get: async () => 'stolen' };
  });
  const platform = createDefaultPlatform(ios);
  assert.equal(platform.secureStorage.protection, 'hardware');
  assert.equal(platform.secureStorage, getNativeSecureStorage(ios));
  assert.equal('deviceKey' in platform, false, 'the browser device key is not offered next to a native store');
  const android: Record<string, unknown> = { Capacitor: storageBridge('android').cap };
  assert.deepEqual(registerNativeSecureStorage(android), { registered: true, platform: 'android', protection: 'os' });
});

test('native store over the bridge: conformance; prefixed keys; iCloud sync off; after-first-unlock-this-device-only; errors carry no detail', async () => {
  const { cap, items, calls } = storageBridge('ios');
  const storage = createBridgeSecureStorage(
    {
      internalSetItem: (o) => cap.nativePromise('SecureStorage', 'internalSetItem', o),
      internalGetItem: (o) => cap.nativePromise('SecureStorage', 'internalGetItem', o) as Promise<{ data?: unknown }>,
      internalRemoveItem: (o) => cap.nativePromise('SecureStorage', 'internalRemoveItem', o),
      internalClearItemsWithPrefix: (o) => cap.nativePromise('SecureStorage', 'internalClearItemsWithPrefix', o),
    },
    'hardware',
  );
  await checkSecureStorageConformance(storage, 'native bridge');
  items.set('other_app_key', 'kept');
  await storage.set('persist:refresh', 'synthetic');
  assert.equal(items.get(`${NATIVE_KEY_PREFIX}persist:refresh`), 'synthetic');
  const set = calls.filter((c) => c.method === 'internalSetItem').at(-1)!;
  assert.deepEqual(set.options, { prefixedKey: 'synclife_persist:refresh', data: 'synthetic', sync: false, access: 3 });
  await storage.clear();
  assert.deepEqual([...items.keys()], ['other_app_key'], 'clear removes only SYNC LIFE items');
  const failing = createBridgeSecureStorage(
    {
      internalSetItem: async () => {
        throw new Error('Keychain error for key synclife_persist:refresh');
      },
      internalGetItem: async () => ({ data: 42 }),
      internalRemoveItem: async () => undefined,
      internalClearItemsWithPrefix: async () => undefined,
    },
    'os',
  );
  await assert.rejects(failing.set('persist:refresh', 'x'), (e: { code?: string; message?: string }) => e.code === 'storage_unavailable' && !e.message!.includes('persist'));
  await assert.rejects(failing.get('persist:refresh'), (e: { code?: string }) => e.code === 'storage_unavailable');
});

// ------------------------------------------------------------------ v0.3 OCR boundary of the native engines

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 232, 0, 0, 1, 144, 8, 6, 0, 0, 0]);
const scratch: OcrScratchFiles = { write: async () => 'file:///synthetic/x.png', remove: async () => undefined };

test('native engines state the v0.3 fields and failure reasons (OcrFailureReason)', async () => {
  const vision = createVisionOcrEngine({ plugin: { recognizeText: async () => ({ width: 1000, height: 400, observations: [] }) }, scratch });
  assert.equal(vision.reportsConfidence, true);
  assert.deepEqual(vision.acceptsMimeTypes, ['image/heic', 'image/tiff'], 'Vision decodes HEIC and TIFF itself');
  const mlkit = createMlKitOcrEngine({
    plugin: {
      processImage: async () => {
        throw new Error('native');
      },
    },
    scratch,
  });
  assert.equal(mlkit.reportsConfidence, false);
  assert.equal(DEFAULT_UNREPORTED_CONFIDENCE, 0.7, 'contract placeholder confidence');
  assert.equal(mlkit.acceptsMimeTypes, undefined);
  const reason = async (p: Promise<{ ok: boolean; error?: { reason?: string } }>) => (await p).error?.reason;
  const ac = new AbortController();
  ac.abort();
  assert.equal(await reason(vision.recognize({ bytes: PNG, mimeType: 'image/png' }, { signal: ac.signal })), 'cancelled');
  assert.equal(await reason(vision.recognize({ bytes: new Uint8Array(0), mimeType: 'image/png' })), 'unreadable_image');
  assert.equal(await reason(vision.recognize({ bytes: new Uint8Array([1, 2, 3, 4]), mimeType: 'image/png' })), 'unsupported_type');
  assert.equal(await reason(vision.recognize({ bytes: PNG, mimeType: 'image/jpeg' })), 'unsupported_type');
  assert.equal(await reason(mlkit.recognize({ bytes: PNG, mimeType: 'image/png' })), 'engine_failed');
  const huge = new Uint8Array(25 * 1024 * 1024 + 1);
  huge.set(PNG);
  assert.equal(await reason(vision.recognize({ bytes: huge, mimeType: 'image/png' })), 'image_too_large');
  assert.ok((await vision.recognize({ bytes: PNG, mimeType: 'image/png' })).ok);
});

// ------------------------------------------------------------------ device-test diagnostics

test('diagnostics (device-test builds only): content-free events on window.synclifeDiagnostics; off by default', async () => {
  const { startNativeShell, DIAGNOSTICS_GLOBAL } = await import('../src/native-shell');
  const page = (diagnostics: boolean) => {
    const vision = { width: 1000, height: 400, observations: [{ text: 'SECRET-WORD Day', confidence: 0.9, box: { x: 0.1, y: 0.5, width: 0.5, height: 0.1 }, words: [{ text: 'SECRET-WORD', box: { x: 0.1, y: 0.5, width: 0.2, height: 0.1 } }, { text: 'Day', box: { x: 0.35, y: 0.5, width: 0.1, height: 0.1 } }] }] };
    const answers: Record<string, (o: Record<string, unknown>) => unknown> = {
      'Filesystem.writeFile': (o) => ({ uri: `file:///synthetic/${o.path as string}` }),
      'VisionTextRecognition.recognizeText': () => vision,
    };
    const headers = [
      { name: 'Filesystem', methods: ['writeFile', 'deleteFile'] },
      { name: 'VisionTextRecognition', methods: ['recognizeText'] },
      { name: 'SecureStorage', methods: ['internalSetItem', 'internalGetItem', 'internalRemoveItem', 'internalClearItemsWithPrefix'] },
    ].map((h) => ({ name: h.name, methods: h.methods.map((name) => ({ name, rtype: 'promise' })) }));
    return {
      document: { querySelector: (s: string) => (diagnostics && s === 'meta[name="synclife-diagnostics"]' ? { getAttribute: () => '1' } : null) },
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => 'ios',
        PluginHeaders: headers,
        nativePromise: async (p: string, m: string, o: Record<string, unknown>) => answers[`${p}.${m}`]?.(o),
      },
    } as Record<string, unknown>;
  };
  const off = page(false);
  assert.equal(startNativeShell(off), null);
  assert.equal(DIAGNOSTICS_GLOBAL in off, false);
  const on = page(true);
  const events = startNativeShell(on)!;
  assert.deepEqual({ ...events[0], at: 'x' }, { at: 'x', event: 'shell', platform: 'ios', storage: 'native hardware', ocr: 'apple-vision (accurate)' });
  const engine = (on.synclifeNativeOcr as { recognize(i: unknown): Promise<{ ok: boolean }> });
  assert.ok((await engine.recognize({ bytes: PNG, mimeType: 'image/png' })).ok);
  const ocr = events.find((e) => e.event === 'ocr')!;
  assert.equal(ocr.event === 'ocr' && ocr.words, 2);
  const json = JSON.stringify((on[DIAGNOSTICS_GLOBAL] as { events(): unknown[] }).events());
  assert.doesNotMatch(json, /SECRET-WORD|Day|file:|synthetic/, 'no text, paths or content in diagnostics');
  assert.ok(Object.isFrozen(on[DIAGNOSTICS_GLOBAL]));
});

test('mobile web build --diagnostics adds the meta tag; the default build does not', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'synclife-mobile-diag-'));
  try {
    const ui = await fakeUi(tmp);
    const diag = await buildMobileWeb({ uiDist: ui, outDir: path.join(tmp, 'diag'), ocr: false, diagnostics: true, quiet: true });
    assert.match(await readFile(path.join(diag.outDir, 'index.html'), 'utf8'), /<meta name="synclife-diagnostics" content="1" \/>/);
    const plain = await buildMobileWeb({ uiDist: ui, outDir: path.join(tmp, 'plain'), ocr: false, quiet: true });
    assert.doesNotMatch(await readFile(path.join(plain.outDir, 'index.html'), 'utf8'), /synclife-diagnostics/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
