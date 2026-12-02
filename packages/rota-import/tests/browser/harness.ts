// Page script for tests/browser.test.ts: the in-app path in a real browser. The canvas
// decoder, the image pipeline and the adapter run on the page; OCR runs in the worker.
// Assets are fetched from the test page's own origin (Playwright serves them from disk).
import type { RotaTemplate } from '@synclife/contracts';
import { createBrowserImagePreparer, createBrowserOcrEngine, createCanvasImageDecoder, createRotaAdapter, vendoredCoreFiles, wasmSimdSupported, type DecodeOptions } from '../../src/index';

const files = vendoredCoreFiles(wasmSimdSupported());
// The shells' factory: nothing is loaded until the first photo is read.
const engine = createBrowserOcrEngine({
  assetBase: '/ocr/',
  fetchBytes: (url) =>
    fetch(url)
      .then((r) => r.arrayBuffer())
      .then((b) => new Uint8Array(b)),
});
const adapter = createRotaAdapter({ ocrEngine: engine, imageDecoder: createCanvasImageDecoder() });
// ISS-050: the same reading with decode + preprocessing in a worker.
const workerAdapter = createRotaAdapter({ ocrEngine: engine, imagePreparer: createBrowserImagePreparer({ assetBase: '/ocr/' }) });
// No worker can start (no Worker, or a policy refuses it): the browser preparer falls back to the main thread.
const blockedAdapter = createRotaAdapter({
  ocrEngine: engine,
  imagePreparer: createBrowserImagePreparer({
    assetBase: '/ocr/',
    createWorker: () => {
      throw new Error('workers refused');
    },
  }),
});

declare global {
  interface Window {
    rotaTest: (b64: string, mimeType: string, template: RotaTemplate, ctx: { calendarId: string; now: string }) => Promise<unknown>;
    rotaCdnRefused: () => Promise<unknown>;
    rotaMeasure: (b64: string, mimeType: string, mode: 'main' | 'worker' | 'blocked', template: RotaTemplate, ctx: { calendarId: string; now: string }, cancelAfterMs?: number) => Promise<unknown>;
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

/**
 * Reads a photo while a PerformanceObserver records main-thread long tasks (> 50 ms); with
 * `cancelAfterMs` it aborts after that delay and reports how long cancelling took.
 */
window.rotaMeasure = async (b64, mimeType, mode, template, ctx, cancelAfterMs) => {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const tasks: { start: number; duration: number }[] = [];
  const observer = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) tasks.push({ start: e.startTime, duration: e.duration });
  });
  observer.observe({ type: 'longtask', buffered: false });
  const controller = new AbortController();
  let abortedAt: number | null = null;
  const t0 = performance.now();
  if (cancelAfterMs !== undefined) {
    setTimeout(() => {
      abortedAt = performance.now();
      controller.abort();
    }, cancelAfterMs);
  }
  const a = mode === 'worker' ? workerAdapter : mode === 'blocked' ? blockedAdapter : adapter;
  const r = await a.extractDetailed({ kind: 'image', name: 'photo', mimeType, bytes }, template, ctx, { signal: controller.signal });
  const end = performance.now();
  await new Promise((resolve) => setTimeout(resolve, 150));
  observer.disconnect();
  const during = tasks.filter((t) => t.start >= t0 - 1 && t.start <= end);
  return {
    ok: r.ok,
    reason: r.ok ? null : (r.error.reason ?? r.error.message),
    batch: r.ok ? r.value.batch : null,
    ms: Math.round(end - t0),
    longTasks: during.length,
    maxLongTask: Math.round(Math.max(0, ...during.map((t) => t.duration))),
    totalLongTask: Math.round(during.reduce((n, t) => n + t.duration, 0)),
    // From the abort() call to the read settling, and from the requested abort time (shows a blocked main thread).
    cancelLatency: abortedAt === null ? null : Math.round(end - abortedAt),
    cancelFromRequest: cancelAfterMs === undefined ? null : Math.round(end - (t0 + cancelAfterMs)),
  };
};
