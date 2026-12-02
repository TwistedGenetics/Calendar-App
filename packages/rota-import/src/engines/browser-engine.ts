// The browser OCR engine as the shells use it (ISS-028): one call that knows the vendored
// file names, picks the SIMD build when the runtime supports it, and loads nothing (no
// worker, no WebAssembly, no language data) until the first photo is read. The host
// serves the output of scripts/bundle-worker.ts from its own origin and supplies the
// function that reads those files, so this package makes no network calls itself.
// Also available as the separate entry `@synclife/rota-import/browser` for lazy import.
import type { OcrEngine } from '../ocr';
import { wasmSimdSupported } from './tesseract-wasm';
import { createTesseractWorkerEngine, type WorkerLike } from './tesseract-worker-client';
import { vendoredCoreFiles } from './vendor-manifest';
import { createWorkerPreparer } from './prepare-client';
import { createInThreadPreparer, type ImagePreparer } from '../image/preparer';
import { createCanvasImageDecoder } from '../image/decode';

/** The page itself can decode images (createImageBitmap plus a canvas). */
const canDecodeOnPage = () => {
  const g = globalThis as { createImageBitmap?: unknown; OffscreenCanvas?: unknown; document?: unknown };
  return typeof g.createImageBitmap === 'function' && (g.OffscreenCanvas !== undefined || g.document !== undefined);
};

export const OCR_WORKER_FILE = 'rota-ocr-worker.js';

export interface BrowserOcrEngineOptions {
  /** Folder on the app's own origin where bundle-worker.ts output is served, e.g. "/ocr/" or "app://ocr/". */
  assetBase: string;
  /** Reads one of those files as bytes (host code, e.g. fetch). Called on first use only. */
  fetchBytes: (url: string) => Promise<Uint8Array>;
  /** Creates the classic worker from its URL. Default: `new Worker(url)`. */
  createWorker?: (url: string) => WorkerLike;
  /** Force the SIMD (true) or plain (false) build. Default: detected. */
  simd?: boolean;
  /** Per-image limit in ms. Default 120 s. */
  timeoutMs?: number;
}

export function createBrowserOcrEngine(options: BrowserOcrEngineOptions): OcrEngine {
  const base = options.assetBase.endsWith('/') ? options.assetBase : `${options.assetBase}/`;
  let files: { script: string; wasm: string } | null = null;
  const pick = () => (files ??= vendoredCoreFiles(options.simd ?? wasmSimdSupported()));
  const makeWorker =
    options.createWorker ??
    ((url: string) => {
      const W = (globalThis as { Worker?: new (u: string) => WorkerLike }).Worker;
      if (!W) throw new Error('Web Workers are not available');
      return new W(url);
    });
  const inner = createTesseractWorkerEngine({
    createWorker: () => makeWorker(`${base}${OCR_WORKER_FILE}`),
    get coreScriptUrl() {
      return `${base}${pick().script}`;
    },
    loadWasm: () => options.fetchBytes(`${base}${pick().wasm}`),
    loadLangData: () => options.fetchBytes(`${base}eng.traineddata`),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  });
  return inner;
}

export interface BrowserImagePreparerOptions {
  /** Same folder as for createBrowserOcrEngine: the preparer runs the same rota-ocr-worker.js. */
  assetBase: string;
  /** Creates the classic worker from its URL. Default: `new Worker(url)`. */
  createWorker?: (url: string) => WorkerLike;
}

/**
 * Photo preparation (decode, straighten, clean) in its own instance of the OCR worker script,
 * so the page's thread stays free (ISS-050). No new file to serve. Falls back to decoding on
 * the page when the worker cannot (no OffscreenCanvas); pass the result to
 * createRotaAdapter({ imagePreparer }).
 */
export function createBrowserImagePreparer(options: BrowserImagePreparerOptions): ImagePreparer {
  const base = options.assetBase.endsWith('/') ? options.assetBase : `${options.assetBase}/`;
  const makeWorker =
    options.createWorker ??
    ((url: string) => {
      const W = (globalThis as { Worker?: new (u: string) => WorkerLike }).Worker;
      if (!W) throw new Error('Web Workers are not available');
      return new W(url);
    });
  return createWorkerPreparer({
    createWorker: () => makeWorker(`${base}${OCR_WORKER_FILE}`),
    // No worker here (or its script cannot load): prepare on the main thread in short steps.
    fallback: () => (canDecodeOnPage() ? createInThreadPreparer(createCanvasImageDecoder()) : undefined),
  });
}
