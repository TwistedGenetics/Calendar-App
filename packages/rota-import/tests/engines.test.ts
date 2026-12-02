// OCR engines: the vendored WebAssembly Tesseract (integrity checks, in-thread engine,
// worker protocol with a simulated worker), the shared TSV parser, and the photo path
// through preprocessing. Tests that need Chrome or the vendored engine use needTools():
// they fail in required mode (SYNCLIFE_REQUIRE_OCR_TOOLS=1) and skip with a reason otherwise.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { FIXTURE_NOW, IDS } from '@synclife/contracts/fixtures';
import {
  createBrowserOcrEngine,
  createRotaAdapter,
  createTesseractWorkerEngine,
  installTesseractWorker,
  isLocalScriptUrl,
  parseTesseractTsv,
  TesseractWasmSession,
  toPgm,
  VENDORED_TESSERACT,
  type OcrEngine,
  type TesseractCoreFactory,
  type WorkerLike,
} from '../src/index';
import { createNodeImageDecoder, createNodeTesseractWasmEngine, VENDOR_DIR } from '../src/node/index';
import type { FromWorker, ToWorker } from '../src/engines/worker-protocol';
import { SAM_TEMPLATE } from '../fixtures/rotas';
import { BENCH_FORMATS } from '../bench/formats';
import { score } from '../bench/metrics';
import { renderScreen } from '../bench/render';
import { chrome, closeChrome, needTools } from './helpers/tools';

const require = createRequire(import.meta.url);
const vendor = (name: string) => new Uint8Array(readFileSync(join(VENDOR_DIR, name)));
const factory = () => require(join(VENDOR_DIR, 'tesseract-core-simd-lstm.js')) as TesseractCoreFactory;

after(closeChrome);

test('vendored files match the pinned SHA-256 manifest', async (t) => {
  if (!(await needTools(t, 'wasm'))) return;
  for (const [name, sha] of Object.entries(VENDORED_TESSERACT.files)) {
    assert.equal(createHash('sha256').update(vendor(name)).digest('hex'), sha, name);
  }
  const licence = readFileSync(join(VENDOR_DIR, 'LICENSE'), 'utf8');
  assert.match(licence, /Apache License\s+Version 2\.0/);
  assert.match(readFileSync(join(VENDOR_DIR, 'eng.traineddata.COPYRIGHT'), 'utf8'), /License: Apache-2\.0/);
});

test('the WebAssembly session refuses tampered engine or language files', async (t) => {
  if (!(await needTools(t, 'wasm'))) return;
  const wasm = vendor('tesseract-core-simd-lstm.wasm');
  const lang = vendor('eng.traineddata');
  const badWasm = wasm.slice();
  badWasm[1000] = badWasm[1000]! ^ 0xff;
  const r1 = await TesseractWasmSession.create({ factory: factory(), wasmBinary: badWasm, langData: lang });
  assert.ok(!r1.ok && r1.error.code === 'unknown' && r1.error.reason === 'engine_unavailable' && /do not match/.test(r1.error.message));
  const badLang = lang.slice();
  badLang[50] = badLang[50]! ^ 0xff;
  const r2 = await TesseractWasmSession.create({ factory: factory(), wasmBinary: wasm, langData: badLang });
  assert.ok(!r2.ok && r2.error.reason === 'engine_unavailable' && /language data does not match/.test(r2.error.message));
  const r3 = await TesseractWasmSession.create({ factory: factory(), wasmBinary: wasm, langData: lang, lang: '../etc' });
  assert.ok(!r3.ok && r3.error.reason === 'engine_unavailable');
});

test('worker script URLs: only the app origin or local files, never a CDN', () => {
  const base = 'https://app.synclife.test/ocr/rota-ocr-worker.js';
  assert.ok(isLocalScriptUrl('/ocr/tesseract-core-simd-lstm.js', base));
  assert.ok(isLocalScriptUrl('tesseract-core-lstm.js', base));
  assert.ok(!isLocalScriptUrl('https://cdn.jsdelivr.net/npm/tesseract.js-core/tesseract-core.js', base));
  assert.ok(!isLocalScriptUrl('data:text/javascript,alert(1)', base));
  assert.ok(!isLocalScriptUrl('javascript:alert(1)', base));
  assert.ok(isLocalScriptUrl('file:///app/ocr/x.js', 'file:///app/ocr/rota-ocr-worker.js'));
  assert.ok(isLocalScriptUrl('capacitor://localhost/ocr/x.js', 'capacitor://localhost/ocr/w.js'));
  assert.ok(!isLocalScriptUrl('https://evil.test/x.js', 'capacitor://localhost/ocr/w.js'));
});

test('Tesseract TSV from the API (no header row) and the CLI (header row) parse the same', () => {
  const rows = ['1\t1\t0\t0\t0\t0\t0\t0\t640\t200\t-1\t', '5\t1\t1\t1\t1\t1\t10\t20\t30\t12\t91.5\tSAM', '5\t1\t1\t1\t1\t2\t50\t20\t12\t12\t-1\t'];
  const api = parseTesseractTsv(rows.join('\n'));
  const cli = parseTesseractTsv(['level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext', ...rows].join('\n'));
  assert.ok(api.ok && cli.ok);
  assert.deepEqual(api.value, cli.value);
  assert.deepEqual(api.value, { width: 640, height: 200, words: [{ text: 'SAM', confidence: 0.915, bbox: { x0: 10, y0: 20, x1: 40, y1: 32 } }] });
  assert.ok(!parseTesseractTsv('<html>').ok);
});

test('toPgm encodes grey and RGBA pixels and rejects inconsistent buffers', () => {
  const pgm = toPgm({ width: 2, height: 1, channels: 4, data: new Uint8Array([255, 255, 255, 255, 0, 0, 0, 255]) })!;
  assert.equal(new TextDecoder().decode(pgm.subarray(0, 11)), 'P5\n2 1\n255\n');
  assert.deepEqual([...pgm.subarray(11)], [255, 0]);
  assert.equal(toPgm({ width: 3, height: 3, channels: 1, data: new Uint8Array(4) }), null);
});

/** Simulated worker: the real worker code (installTesseractWorker) on a fake scope, messages cloned as structured data. */
function simulatedWorker(onImport?: (url: string) => void): WorkerLike & { terminated: boolean } {
  const toPage: ((e: { data: FromWorker }) => void)[] = [];
  const toWorker: ((e: { data: ToWorker }) => void)[] = [];
  const scope = {
    location: { href: 'https://app.synclife.test/ocr/rota-ocr-worker.js' },
    TesseractCore: undefined as TesseractCoreFactory | undefined,
    importScripts(url: string) {
      onImport?.(url);
      scope.TesseractCore = factory();
    },
    postMessage(m: FromWorker) {
      queueMicrotask(() => toPage.forEach((l) => l({ data: structuredClone(m) })));
    },
    addEventListener(_t: 'message', l: (e: { data: ToWorker }) => void) {
      toWorker.push(l);
    },
  };
  installTesseractWorker(scope);
  const w = {
    terminated: false,
    postMessage(m: ToWorker) {
      queueMicrotask(() => toWorker.forEach((l) => l({ data: structuredClone(m) })));
    },
    addEventListener(type: 'message' | 'error', l: (e: never) => void) {
      if (type === 'message') toPage.push(l as (e: { data: FromWorker }) => void);
    },
    terminate() {
      w.terminated = true;
    },
  };
  return w;
}

test('worker protocol: a CDN core URL is refused before anything is loaded', async (t) => {
  if (!(await needTools(t, 'wasm'))) return;
  const imported: string[] = [];
  const engine = createTesseractWorkerEngine({
    createWorker: () => simulatedWorker((u) => imported.push(u)),
    coreScriptUrl: 'https://cdn.example.com/tesseract-core.js',
    loadWasm: async () => vendor('tesseract-core-simd-lstm.wasm'),
    loadLangData: async () => vendor('eng.traineddata'),
  });
  const r = await engine.recognize({ bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), mimeType: 'image/png' });
  assert.ok(!r.ok && /loaded from the app itself/.test(r.error.message));
  assert.deepEqual(imported, []);
});

async function extractWith(engine: OcrEngine, png: Uint8Array, preprocess: boolean) {
  const adapter = createRotaAdapter({ ocrEngine: engine, ...(preprocess ? { imageDecoder: createNodeImageDecoder() } : {}) });
  return adapter.extractDetailed({ kind: 'image', name: 'rota.png', mimeType: 'image/png', bytes: png }, SAM_TEMPLATE, { calendarId: IDS.samWork, now: FIXTURE_NOW });
}

test('WebAssembly engine through the worker protocol reads a synthetic rota end to end (preprocessed)', async (t) => {
  if (!(await needTools(t, 'chrome', 'wasm'))) return;
  const b = (await chrome())!;
  const format = BENCH_FORMATS.find((f) => f.name === 'A-grid-two-week')!;
  const shot = await renderScreen(b, format.spec, format.style, 1);
  const worker = simulatedWorker();
  const engine = createTesseractWorkerEngine({
    createWorker: () => worker,
    coreScriptUrl: '/ocr/tesseract-core-simd-lstm.js',
    loadWasm: async () => vendor('tesseract-core-simd-lstm.wasm'),
    loadLangData: async () => vendor('eng.traineddata'),
  });
  const r = await extractWith(engine, shot.bytes, true);
  assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
  const s = score(r.value.batch, format.truth);
  assert.equal(s.wrongValues, 0, JSON.stringify(s.wrong));
  assert.ok(s.exactEntries >= 12, `exact ${s.exactEntries}/14`);
  assert.ok(r.value.page && r.value.page.report && r.value.page.width > shot.width, 'small text was scaled up');
  assert.ok(!JSON.stringify(r.value.batch).match(/ALEX|PRIYA|JORDAN|CASEY|RILEY/), 'no colleague names');
  await engine.dispose?.();
  assert.ok(worker.terminated);
});

test('in-thread WebAssembly engine: raw image bytes and preprocessed pixels', async (t) => {
  if (!(await needTools(t, 'chrome', 'wasm'))) return;
  const b = (await chrome())!;
  const format = BENCH_FORMATS.find((f) => f.name === 'C-dense-compact-times')!;
  const shot = await renderScreen(b, format.spec, format.style, 1);
  const engine = createNodeTesseractWasmEngine();
  const raw = await extractWith(engine, shot.bytes, false);
  assert.ok(raw.ok);
  const pre = await extractWith(engine, shot.bytes, true);
  assert.ok(pre.ok);
  const sRaw = score(raw.value.batch, format.truth);
  const sPre = score(pre.value.batch, format.truth);
  assert.equal(sRaw.wrongValues + sPre.wrongValues, 0);
  assert.ok(sPre.exactEntries >= sRaw.exactEntries, `preprocessing does not lose entries (${sPre.exactEntries} vs ${sRaw.exactEntries})`);
  assert.ok(sPre.exactEntries >= 12, `exact ${sPre.exactEntries}/14 after preprocessing`);
  await engine.dispose?.();
});

test('worker engine: a hung worker times out, an abort stops it, and both terminate the worker', async () => {
  const made: { terminated: boolean }[] = [];
  const silentWorker = (): WorkerLike & { terminated: boolean } => {
    const listeners: ((e: { data: FromWorker }) => void)[] = [];
    const w = {
      terminated: false,
      postMessage(m: ToWorker) {
        if (m.type === 'init') queueMicrotask(() => listeners.forEach((l) => l({ data: { type: 'ready' } })));
        // recognize: never answers
      },
      addEventListener(type: 'message' | 'error', l: (e: never) => void) {
        if (type === 'message') listeners.push(l as (e: { data: FromWorker }) => void);
      },
      terminate() {
        w.terminated = true;
      },
    };
    made.push(w);
    return w;
  };
  const engine = createTesseractWorkerEngine({ createWorker: silentWorker, coreScriptUrl: '/ocr/x.js', loadWasm: async () => new Uint8Array(4), loadLangData: async () => new Uint8Array(4), timeoutMs: 50 });
  const image = { bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), mimeType: 'image/png' };
  const timedOut = await engine.recognize(image);
  assert.ok(!timedOut.ok && /too long/.test(timedOut.error.message));
  assert.equal(made[0]!.terminated, true);
  const controller = new AbortController();
  const pending = engine.recognize(image, { signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  const aborted = await pending;
  assert.ok(!aborted.ok && /cancelled/.test(aborted.error.message));
  assert.equal(made[1]!.terminated, true, 'a new worker was started and then stopped');
});

test('createBrowserOcrEngine: nothing is loaded until the first photo; vendored names and same-origin URLs', async (t) => {
  if (!(await needTools(t, 'wasm'))) return;
  const fetched: string[] = [];
  const created: string[] = [];
  const imported: string[] = [];
  const engine = createBrowserOcrEngine({
    assetBase: '/ocr',
    simd: true,
    createWorker: (url) => {
      created.push(url);
      return simulatedWorker((u) => imported.push(u));
    },
    fetchBytes: async (url) => {
      fetched.push(url);
      return vendor(url.slice('/ocr/'.length));
    },
  });
  assert.deepEqual([fetched, created], [[], []], 'constructing the engine loads nothing');
  const r = await engine.recognize({ bytes: new Uint8Array(0), mimeType: 'image/png', pixels: { width: 64, height: 32, channels: 1, data: new Uint8Array(64 * 32).fill(255) } }, { preprocessed: true });
  assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
  assert.deepEqual(fetched.sort(), ['/ocr/eng.traineddata', '/ocr/tesseract-core-simd-lstm.wasm']);
  assert.deepEqual(created, ['/ocr/rota-ocr-worker.js']);
  assert.deepEqual(imported, ['/ocr/tesseract-core-simd-lstm.js']);
  await engine.dispose?.();
  const noWorker = createBrowserOcrEngine({ assetBase: '/ocr/', fetchBytes: async () => new Uint8Array(4) });
  const r2 = await noWorker.recognize({ bytes: new Uint8Array(0), mimeType: 'image/png' });
  assert.ok(!r2.ok && r2.error.code === 'unknown', 'no Worker in this runtime: a typed error, not a throw');
});
