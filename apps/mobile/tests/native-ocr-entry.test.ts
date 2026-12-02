// Native OCR registration (ISS-029) against a mocked Capacitor native bridge:
// feature-detected (nothing without Capacitor, the platform or the plugins),
// plugins reached only through declared methods, the UI's createDefaultPlatform
// picks the engine up, scratch purge finishes before the first photo, no network.
// Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDefaultPlatform, getNativeOcrEngine, NATIVE_OCR_GLOBAL } from '@synclife/platform';
import { nativePlugin, NATIVE_OCR_PLUGINS, registerNativeOcr, type CapacitorBridgeLike } from '../src/native-ocr-entry';
import { buildMobileWeb, insertNativeOcrScript, NATIVE_OCR_SCRIPT_TAG } from '../scripts/build-web';

// A synthetic PNG header (1000 x 400); the native side would read the real file.
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...be32(13), 0x49, 0x48, 0x44, 0x52, ...be32(1000), ...be32(400), 8, 6, 0, 0, 0]);

type Call = { plugin: string; method: string; options: unknown };

function bridge(platform: 'ios' | 'android' | 'web', plugins: Record<string, string[]>, answers: Record<string, (o: unknown) => unknown> = {}) {
  const calls: Call[] = [];
  const order: string[] = [];
  const cap: CapacitorBridgeLike = {
    isNativePlatform: () => platform !== 'web',
    getPlatform: () => platform,
    PluginHeaders: Object.entries(plugins).map(([name, methods]) => ({ name, methods: methods.map((m) => ({ name: m, rtype: 'promise' })) })),
    nativePromise: async (plugin, method, options) => {
      calls.push({ plugin, method, options });
      order.push(`${plugin}.${method}`);
      const answer = answers[`${plugin}.${method}`];
      if (answer) return answer(options);
      if (method === 'writeFile') return { uri: `file:///synthetic/cache/${(options as { path: string }).path}` };
      return undefined;
    },
  };
  return { cap, calls, order };
}

const FS = { Filesystem: ['writeFile', 'deleteFile', 'rmdir', 'readFile'] };
const VISION_RESULT = {
  width: 1000,
  height: 400,
  observations: [
    { text: 'Mon 07/12 Day', confidence: 0.93, box: { x: 0.1, y: 0.5, width: 0.5, height: 0.1 }, words: [{ text: 'Mon', box: { x: 0.1, y: 0.5, width: 0.1, height: 0.1 } }, { text: '07/12', box: { x: 0.25, y: 0.5, width: 0.15, height: 0.1 } }, { text: 'Day', box: { x: 0.45, y: 0.5, width: 0.1, height: 0.1 } }] },
  ],
};

test('no Capacitor, the web platform or an unknown platform: nothing is registered', () => {
  assert.deepEqual(registerNativeOcr({}), { registered: false, reason: 'not-native' });
  assert.deepEqual(registerNativeOcr({ Capacitor: null }), { registered: false, reason: 'not-native' });
  assert.deepEqual(registerNativeOcr({ Capacitor: bridge('web', { ...FS, VisionTextRecognition: ['recognizeText'] }).cap }), { registered: false, reason: 'not-native' });
  assert.deepEqual(registerNativeOcr({ Capacitor: { isNativePlatform: () => { throw new Error('x'); } } }), { registered: false, reason: 'not-native' });
  const g = { Capacitor: { ...bridge('ios', FS).cap, getPlatform: () => 'electron' } };
  assert.deepEqual(registerNativeOcr(g), { registered: false, reason: 'unsupported-platform' });
  assert.equal(getNativeOcrEngine(g), null);
});

test('missing plugins or undeclared methods: nothing is registered, the UI keeps the sample-only path', () => {
  const cases: Record<string, string[]>[] = [
    {}, // no plugins in the app at all
    FS, // filesystem only
    { VisionTextRecognition: ['recognizeText'] }, // no filesystem for the scratch copy
    { ...FS, VisionTextRecognition: ['somethingElse'] }, // method not declared
    { ...FS, TextRecognition: ['processImage'] }, // the Android plugin on iOS
    { Filesystem: ['writeFile'], VisionTextRecognition: ['recognizeText'] }, // deleteFile missing: copies could outlive the call
  ];
  for (const plugins of cases) {
    const g: Record<string, unknown> = { Capacitor: bridge('ios', plugins).cap };
    assert.deepEqual(registerNativeOcr(g), { registered: false, reason: 'plugin-missing' }, JSON.stringify(plugins));
    assert.equal('ocrEngine' in createDefaultPlatform(g), false);
  }
  assert.deepEqual(registerNativeOcr({ Capacitor: { ...bridge('ios', { ...FS, VisionTextRecognition: ['recognizeText'] }).cap, nativePromise: undefined } }), { registered: false, reason: 'plugin-missing' });
});

test('nativePlugin exposes only declared promise methods and calls the bridge directly', async () => {
  const { cap, calls } = bridge('ios', { Filesystem: ['writeFile', 'deleteFile'] });
  (cap.PluginHeaders as { name: string; methods: { name: string; rtype: string }[] }[])[0]!.methods.push({ name: 'watch', rtype: 'callback' });
  const fs = nativePlugin<Record<string, (o: unknown) => Promise<unknown>>>(cap, 'Filesystem', ['writeFile', 'deleteFile'], ['rmdir', 'watch']);
  assert.ok(fs && Object.isFrozen(fs));
  assert.deepEqual(Object.keys(fs).sort(), ['deleteFile', 'writeFile'], 'rmdir not declared, watch is not a promise method');
  await fs.deleteFile!({ path: 'x', directory: 'CACHE' });
  assert.deepEqual(calls, [{ plugin: 'Filesystem', method: 'deleteFile', options: { path: 'x', directory: 'CACHE' } }]);
  assert.equal(nativePlugin(cap, 'Missing', ['x']), null);
});

test('iOS: Vision engine registered for the UI; purge before the first photo; scratch copy deleted; only plugin calls, no network', async () => {
  const { cap, calls, order } = bridge('ios', { ...FS, VisionTextRecognition: ['recognizeText'] }, { 'VisionTextRecognition.recognizeText': () => VISION_RESULT });
  const g: Record<string, unknown> = { Capacitor: cap };
  assert.deepEqual(registerNativeOcr(g), { registered: true, platform: 'ios', engine: 'apple-vision (accurate)' });
  assert.deepEqual(registerNativeOcr(g), { registered: false, reason: 'already-registered' });
  const platform = createDefaultPlatform(g);
  assert.equal(platform.kind, 'web', 'plugins for files and storage are wired separately (proposal platform-003)');
  assert.equal(platform.ocrEngine?.name, 'apple-vision (accurate)');
  assert.ok(Object.isFrozen(g[NATIVE_OCR_GLOBAL]));
  const r = await platform.ocrEngine!.recognize({ bytes: PNG, mimeType: 'image/png' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.value.words.map((w) => w.text), ['Mon', '07/12', 'Day']);
  assert.equal(r.value.width, 1000);
  assert.deepEqual(order, ['Filesystem.rmdir', 'Filesystem.writeFile', 'VisionTextRecognition.recognizeText', 'Filesystem.deleteFile']);
  const write = calls.find((c) => c.method === 'writeFile')!.options as { path: string; directory: string };
  assert.match(write.path, /^synclife-ocr\/[0-9a-f]{32}\.png$/);
  assert.equal(write.directory, 'CACHE');
  const vision = calls.find((c) => c.plugin === 'VisionTextRecognition')!.options as { path: string; usesLanguageCorrection: boolean };
  assert.equal(vision.path, `file:///synthetic/cache/${write.path}`);
  assert.equal(vision.usesLanguageCorrection, false);
  assert.deepEqual(calls.find((c) => c.method === 'deleteFile')!.options, { path: write.path, directory: 'CACHE' });
});

test('Android: ML Kit engine registered; a failing native call returns an error result and still deletes the copy', async () => {
  const { cap, order } = bridge('android', { ...FS, TextRecognition: ['processImage'] }, {
    'TextRecognition.processImage': () => {
      throw new Error('native failure with no document text');
    },
  });
  const g: Record<string, unknown> = { Capacitor: cap };
  assert.deepEqual(registerNativeOcr(g), { registered: true, platform: 'android', engine: 'google-mlkit-text-v2 (latin)' });
  const r = await getNativeOcrEngine(g)!.recognize({ bytes: PNG, mimeType: 'image/png' });
  assert.equal(r.ok, false);
  assert.ok(order.includes('Filesystem.deleteFile'));
  assert.ok(!order.some((o) => o.startsWith('VisionTextRecognition')));
});

test('a purge that fails does not block reading; a cancelled call never reaches the plugin', async () => {
  const { cap, order } = bridge('ios', { ...FS, VisionTextRecognition: ['recognizeText'] }, {
    'Filesystem.rmdir': () => {
      throw new Error('nothing to purge');
    },
    'VisionTextRecognition.recognizeText': () => VISION_RESULT,
  });
  const g: Record<string, unknown> = { Capacitor: cap };
  registerNativeOcr(g);
  const engine = getNativeOcrEngine(g)!;
  const ac = new AbortController();
  ac.abort();
  assert.equal((await engine.recognize({ bytes: PNG, mimeType: 'image/png' }, { signal: ac.signal })).ok, false);
  assert.ok(!order.includes('VisionTextRecognition.recognizeText'));
  assert.ok((await engine.recognize({ bytes: PNG, mimeType: 'image/png' })).ok);
});

test('plugin names match the native code', async () => {
  const swift = await readFile(path.resolve(path.dirname(new URL(import.meta.url).pathname), '../native/ios/VisionTextRecognitionPlugin.swift'), 'utf8');
  assert.match(swift, new RegExp(`jsName = "${NATIVE_OCR_PLUGINS.vision.name}"`));
  assert.match(swift, /CAPPluginMethod\(name: "recognizeText", returnType: CAPPluginReturnPromise\)/);
  assert.equal(NATIVE_OCR_PLUGINS.mlkit.name, 'TextRecognition', "@capacitor-mlkit/text-recognition 8.2.2: registerPlugin('TextRecognition')");
});

test('mobile web build: UI bundle byte for byte, native-ocr.js before app.js, no network code', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'synclife-mobile-web-'));
  try {
    const ui = path.join(tmp, 'ui');
    await mkdir(ui);
    const page = '<!doctype html><html><head><meta charset="utf-8" /><link rel="stylesheet" href="./app.css" /></head><body><div id="root"></div>\n    <script defer src="./app.js"></script>\n  </body></html>';
    await writeFile(path.join(ui, 'index.html'), page);
    await writeFile(path.join(ui, 'app.js'), '/* synthetic UI bundle */');
    await writeFile(path.join(ui, 'app.css'), ':root{}');
    const out = await buildMobileWeb({ uiDist: ui, outDir: path.join(tmp, 'web'), quiet: true });
    assert.deepEqual(out.files, ['app.css', 'app.js', 'index.html', 'native-ocr.js']);
    assert.equal(await readFile(path.join(out.outDir, 'app.js'), 'utf8'), '/* synthetic UI bundle */');
    const html = await readFile(path.join(out.outDir, 'index.html'), 'utf8');
    assert.ok(html.indexOf(NATIVE_OCR_SCRIPT_TAG) > 0 && html.indexOf(NATIVE_OCR_SCRIPT_TAG) < html.indexOf('./app.js'));
    const script = await readFile(path.join(out.outDir, 'native-ocr.js'), 'utf8');
    assert.ok(script.length < 30_000, `native-ocr.js is ${script.length} bytes`);
    assert.doesNotMatch(script, /fetch\(|XMLHttpRequest|https?:\/\/|WebAssembly|console\./);
    assert.match(script, /synclifeNativeOcr/);
    assert.throws(() => insertNativeOcrScript(html), /already loads/);
    assert.throws(() => insertNativeOcrScript('<html></html>'), /expected exactly one/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
