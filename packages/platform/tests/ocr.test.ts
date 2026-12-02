// Shell OCR selection (ADR-014, ISS-028/029): the engine appears only when the
// shell ships the assets (meta tag) or installed a native engine; every asset URL
// stays on the page's own origin; nothing loads until the first photo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { OcrDocument } from '@synclife/contracts';
import {
  browserOcrEnvironment,
  createDefaultPlatform,
  createShellOcrEngine,
  ELECTRON_BRIDGE_GLOBAL,
  findShellOcrEngine,
  formatOcrMeta,
  getNativeOcrEngine,
  installNativeOcrEngine,
  NATIVE_OCR_GLOBAL,
  OCR_META_NAME,
  ocrRuntimeFiles,
  parseOcrMeta,
  type OcrEngine,
  type ShellOcrEnvironment,
} from '@synclife/platform';
import type { WorkerLike } from '@synclife/rota-import';

const DOC: OcrDocument = { width: 100, height: 40, words: [{ text: 'Day', confidence: 0.9, bbox: { x0: 1, y0: 2, x1: 30, y1: 20 } }] };
const META = 'version=1; path=./ocr/; builds=simd';

interface Recorded {
  workers: string[];
  fetched: string[];
  messages: unknown[];
}

function fakeEnv(overrides: Partial<ShellOcrEnvironment> = {}, rec: Recorded = { workers: [], fetched: [], messages: [] }): { env: ShellOcrEnvironment; rec: Recorded } {
  const env: ShellOcrEnvironment = {
    readMeta: () => META,
    baseUrl: 'https://synclife.example.org/app/index.html',
    pageUrl: 'https://synclife.example.org/app/index.html?frame=mac',
    capable: true,
    simdSupported: () => true,
    createWorker: (url) => {
      rec.workers.push(url);
      const listeners = new Map<string, ((e: { data: unknown }) => void)[]>();
      const emit = (data: unknown) => queueMicrotask(() => listeners.get('message')?.forEach((l) => l({ data })));
      const worker = {
        postMessage(message: { type: string; id?: number }) {
          rec.messages.push(message);
          if (message.type === 'init') emit({ type: 'ready' });
          else emit({ type: 'result', id: message.id, result: { ok: true, value: DOC } });
        },
        addEventListener(type: string, l: (e: { data: unknown }) => void) {
          listeners.set(type, [...(listeners.get(type) ?? []), l]);
        },
        terminate() {},
      };
      return worker as unknown as WorkerLike;
    },
    fetchBytes: async (url) => {
      rec.fetched.push(url);
      return new Uint8Array([1, 2, 3]);
    },
    ...overrides,
  };
  return { env, rec };
}

test('meta tag: strict format round-trips; anything unexpected disables OCR', () => {
  assert.equal(formatOcrMeta({ path: './ocr/', builds: ['simd'] }), META);
  assert.deepEqual(parseOcrMeta(META), { version: 1, path: './ocr/', builds: ['simd'] });
  assert.deepEqual(parseOcrMeta(' version=1 ;path=./ocr/;builds=simd,baseline; '), { version: 1, path: './ocr/', builds: ['simd', 'baseline'] });
  for (const bad of [
    null,
    '',
    'version=2; path=./ocr/; builds=simd',
    'version=1; path=https://cdn.example.com/ocr/; builds=simd',
    'version=1; path=//cdn.example.com/ocr/; builds=simd',
    'version=1; path=../ocr/; builds=simd',
    'version=1; path=./ocr; builds=simd',
    'version=1; path=./OCR/; builds=simd',
    'version=1; path=./ocr/x/; builds=simd',
    'version=1; path=./ocr/; builds=',
    'version=1; path=./ocr/; builds=simd,simd',
    'version=1; path=./ocr/; builds=avx',
    'version=1; path=./ocr/; builds=simd; src=https://x',
    'version=1; version=1; path=./ocr/; builds=simd',
    'version=1; path; builds=simd',
    'x'.repeat(201),
  ]) {
    assert.equal(parseOcrMeta(bad), null, String(bad));
  }
  assert.throws(() => formatOcrMeta({ path: 'https://cdn.example.com/', builds: ['simd'] }));
});

test('runtime file list: worker, the chosen core builds and the language data', () => {
  assert.deepEqual(ocrRuntimeFiles(['simd']), ['rota-ocr-worker.js', 'tesseract-core-simd-lstm.js', 'tesseract-core-simd-lstm.wasm', 'eng.traineddata']);
  assert.deepEqual(ocrRuntimeFiles(['simd', 'baseline']).length, 6);
});

test('no meta tag, a bad tag or a runtime without workers/WebAssembly: no engine', () => {
  assert.equal(createShellOcrEngine(null), null);
  assert.equal(createShellOcrEngine(fakeEnv({ readMeta: () => null }).env), null);
  assert.equal(createShellOcrEngine(fakeEnv({ readMeta: () => 'version=1; path=https://cdn.example.com/; builds=simd' }).env), null);
  assert.equal(createShellOcrEngine(fakeEnv({ capable: false }).env), null);
});

test('only the SIMD build shipped and no SIMD support: no engine; the baseline build is used when shipped', async () => {
  assert.equal(createShellOcrEngine(fakeEnv({ simdSupported: () => false }).env), null);
  const { env, rec } = fakeEnv({ simdSupported: () => false, readMeta: () => 'version=1; path=./ocr/; builds=simd,baseline' });
  const engine = createShellOcrEngine(env);
  assert.ok(engine);
  assert.ok((await engine.recognize({ bytes: new Uint8Array(1), mimeType: 'image/png' })).ok);
  assert.deepEqual(rec.fetched.sort(), ['https://synclife.example.org/app/ocr/eng.traineddata', 'https://synclife.example.org/app/ocr/tesseract-core-lstm.wasm']);
  assert.equal((rec.messages[0] as { coreScriptUrl: string }).coreScriptUrl, 'https://synclife.example.org/app/ocr/tesseract-core-lstm.js');
});

test('engine is lazy: nothing is fetched and no worker starts until the first photo', async () => {
  const { env, rec } = fakeEnv();
  const engine = createShellOcrEngine(env);
  assert.ok(engine);
  assert.match(engine.name, /^tesseract-wasm-worker /);
  assert.deepEqual(structuredClone(rec), { workers: [], fetched: [], messages: [] });
  const r = await engine.recognize({ bytes: new Uint8Array(1), mimeType: 'image/png' });
  assert.deepEqual(r, { ok: true, value: DOC });
  // Assets resolve against the page (sub-path hosting works) and stay on its origin.
  assert.deepEqual(rec.workers, ['https://synclife.example.org/app/ocr/rota-ocr-worker.js']);
  assert.deepEqual(rec.fetched.sort(), ['https://synclife.example.org/app/ocr/eng.traineddata', 'https://synclife.example.org/app/ocr/tesseract-core-simd-lstm.wasm']);
  const init = rec.messages[0] as { type: string; coreScriptUrl: string };
  assert.equal(init.type, 'init');
  assert.equal(init.coreScriptUrl, 'https://synclife.example.org/app/ocr/tesseract-core-simd-lstm.js');
  await engine.recognize({ bytes: new Uint8Array(1), mimeType: 'image/png' });
  assert.equal(rec.workers.length, 1, 'one worker reused');
  assert.equal(rec.fetched.length, 2, 'assets loaded once');
});

test('desktop app:// origin is accepted; file:, data: and foreign base URLs are not', () => {
  assert.ok(createShellOcrEngine(fakeEnv({ baseUrl: 'app://synclife/index.html', pageUrl: 'app://synclife/index.html' }).env));
  assert.equal(createShellOcrEngine(fakeEnv({ baseUrl: 'file:///Users/x/index.html', pageUrl: 'file:///Users/x/index.html' }).env), null);
  assert.equal(createShellOcrEngine(fakeEnv({ baseUrl: 'data:text/html,x', pageUrl: 'data:text/html,x' }).env), null);
  // A <base href> pointing elsewhere must not move the assets to another origin.
  assert.equal(createShellOcrEngine(fakeEnv({ baseUrl: 'https://cdn.example.com/' }).env), null);
  assert.equal(createShellOcrEngine(fakeEnv({ baseUrl: 'not a url' }).env), null);
});

test('browserOcrEnvironment reads the meta tag and fetches same-origin only, without following redirects', async () => {
  const calls: { url: string; init: Record<string, unknown> }[] = [];
  const page = {
    document: {
      baseURI: 'https://synclife.example.org/',
      querySelector: (sel: string) => (sel === `meta[name="${OCR_META_NAME}"]` ? { getAttribute: (n: string) => (n === 'content' ? META : null) } : null),
    },
    location: { href: 'https://synclife.example.org/' },
    Worker: function Worker() {},
    WebAssembly: {},
    fetch: async (url: string, init: Record<string, unknown>) => {
      calls.push({ url, init });
      return { ok: !url.includes('missing'), arrayBuffer: async () => new ArrayBuffer(4) };
    },
  };
  const env = browserOcrEnvironment(page);
  assert.ok(env);
  assert.equal(env.readMeta(), META);
  assert.equal(env.capable, true);
  assert.deepEqual(await env.fetchBytes('https://synclife.example.org/ocr/eng.traineddata'), new Uint8Array(4));
  assert.deepEqual(calls[0]!.init, { credentials: 'same-origin', redirect: 'error', mode: 'same-origin' });
  await assert.rejects(env.fetchBytes('https://synclife.example.org/ocr/missing'));
  assert.equal(browserOcrEnvironment({}), null, 'no document (Node, workers)');
  assert.equal(browserOcrEnvironment({ ...page, Worker: undefined })?.capable, false);
});

test('native engine: installed once, frozen and read-only; invalid engines are refused', async () => {
  const g: Record<string, unknown> = {};
  let calls = 0;
  const engine: OcrEngine = {
    name: 'apple-vision ios18',
    acceptsPixels: false,
    recognize: async () => {
      calls++;
      return { ok: true, value: DOC };
    },
  };
  assert.equal(getNativeOcrEngine(g), null);
  assert.equal(installNativeOcrEngine(g, { name: 'x' } as unknown as OcrEngine), false);
  assert.equal(installNativeOcrEngine(g, engine), true);
  const installed = getNativeOcrEngine(g);
  assert.ok(installed && Object.isFrozen(installed));
  assert.notEqual(installed, engine, 'a facade, not the shell object');
  assert.equal(installed.name, 'apple-vision ios18');
  assert.deepEqual(await installed.recognize({ bytes: new Uint8Array(1), mimeType: 'image/png' }), { ok: true, value: DOC });
  assert.equal(calls, 1);
  assert.equal(installNativeOcrEngine(g, { ...engine, name: 'other' }), false, 'cannot be replaced');
  assert.throws(() => {
    g[NATIVE_OCR_GLOBAL] = { name: 'evil', recognize: async () => ({ ok: true, value: DOC }) };
  });
  assert.equal(getNativeOcrEngine(g)?.name, 'apple-vision ios18');
  assert.equal(getNativeOcrEngine({ [NATIVE_OCR_GLOBAL]: { name: 'x', recognize: 'no' } }), null);
});

test('createDefaultPlatform: ocrEngine only when the shell provides one; native wins over WebAssembly', () => {
  assert.equal('ocrEngine' in createDefaultPlatform({}), false);
  const g: Record<string, unknown> = {};
  installNativeOcrEngine(g, { name: 'mlkit android', recognize: async () => ({ ok: true, value: DOC }) });
  const web = createDefaultPlatform(g);
  assert.equal(web.kind, 'web');
  assert.equal(web.ocrEngine?.name, 'mlkit android');
  assert.equal(findShellOcrEngine(g)?.name, 'mlkit android');
  const bridge = { version: 1, pickFile: async () => ({ ok: true, value: null }) } as unknown;
  const electron = createDefaultPlatform({ [ELECTRON_BRIDGE_GLOBAL]: bridge, [NATIVE_OCR_GLOBAL]: getNativeOcrEngine(g) });
  assert.equal(electron.kind, 'electron');
  assert.equal(electron.ocrEngine?.name, 'mlkit android');
});
