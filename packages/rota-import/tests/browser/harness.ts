// Page script for tests/browser.test.ts: the in-app path in a real browser. The canvas
// decoder, the image pipeline and the adapter run on the page; OCR runs in the worker.
// Assets are fetched from the test page's own origin (Playwright serves them from disk).
import type { RotaTemplate } from '@synclife/contracts';
import { createCanvasImageDecoder, createRotaAdapter, createTesseractWorkerEngine, vendoredCoreFiles, wasmSimdSupported, type DecodeOptions } from '../../src/index';

const files = vendoredCoreFiles(wasmSimdSupported());
const load = (name: string) =>
  fetch(`/ocr/${name}`)
    .then((r) => r.arrayBuffer())
    .then((b) => new Uint8Array(b));
const engine = createTesseractWorkerEngine({
  createWorker: () => new Worker('/ocr/rota-ocr-worker.js'),
  coreScriptUrl: `/ocr/${files.script}`,
  loadWasm: () => load(files.wasm),
  loadLangData: () => load('eng.traineddata'),
});
const adapter = createRotaAdapter({ ocrEngine: engine, imageDecoder: createCanvasImageDecoder() });

declare global {
  interface Window {
    rotaTest: (b64: string, mimeType: string, template: RotaTemplate, ctx: { calendarId: string; now: string }) => Promise<unknown>;
    rotaCdnRefused: () => Promise<unknown>;
    rotaDecode: (source: { b64?: string; synthetic?: { width: number; height: number } }, mimeType: string, options: DecodeOptions) => Promise<unknown>;
  }
}

/** Decodes with the real canvas decoder, counting how often the browser was asked to decode. */
window.rotaDecode = async (source, mimeType, options) => {
  let bytes: Uint8Array;
  if (source.synthetic) {
    const c = new OffscreenCanvas(source.synthetic.width, source.synthetic.height);
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#222';
    for (let y = 0; y < c.height; y += 97) ctx.fillRect(0, y, c.width, 3);
    bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
  } else bytes = Uint8Array.from(atob(source.b64!), (ch) => ch.charCodeAt(0));
  const original = globalThis.createImageBitmap;
  let calls = 0;
  globalThis.createImageBitmap = ((...args: Parameters<typeof createImageBitmap>) => {
    calls++;
    return original(...args);
  }) as typeof createImageBitmap;
  try {
    const r = await createCanvasImageDecoder().decode(bytes, mimeType, options);
    return r.ok ? { ok: true, width: r.value.width, height: r.value.height, calls } : { ok: false, reason: r.error.reason, message: r.error.message, calls };
  } finally {
    globalThis.createImageBitmap = original;
  }
};

window.rotaTest = async (b64, mimeType, template, ctx) => {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const t0 = performance.now();
  const r = await adapter.extractDetailed({ kind: 'image', name: 'photo', mimeType, bytes }, template, ctx);
  const ms = Math.round(performance.now() - t0);
  if (!r.ok) return { ok: false, error: r.error, ms, simd: files.script };
  return { ok: true, batch: r.value.batch, report: r.value.page?.report ?? null, passes: r.value.passes, ms, simd: files.script };
};

/** The worker refuses a core script from another origin. */
window.rotaCdnRefused = () =>
  new Promise((resolve) => {
    const w = new Worker('/ocr/rota-ocr-worker.js');
    w.addEventListener('message', (e) => {
      resolve(e.data);
      w.terminate();
    });
    w.postMessage({ type: 'init', coreScriptUrl: 'https://cdn.example.com/tesseract-core.js', wasm: new ArrayBuffer(8), langData: new ArrayBuffer(8), lang: 'eng' });
  });
