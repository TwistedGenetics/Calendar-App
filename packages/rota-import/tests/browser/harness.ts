// Page script for tests/browser.test.ts: the in-app path in a real browser. The canvas
// decoder, the image pipeline and the adapter run on the page; OCR runs in the worker.
// Assets are fetched from the test page's own origin (Playwright serves them from disk).
import type { RotaTemplate } from '@synclife/contracts';
import { createCanvasImageDecoder, createRotaAdapter, createTesseractWorkerEngine, vendoredCoreFiles, wasmSimdSupported } from '../../src/index';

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
  }
}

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
