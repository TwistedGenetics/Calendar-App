// Web Worker entry for the WebAssembly OCR engine and for photo preparation (ISS-050: decode,
// straighten and clean off the page's thread). The app bundles this file as a classic worker
// script (see scripts/bundle-worker.ts) and serves it together with the vendored
// tesseract-core-*.js; one instance reads text, another can prepare photos. The worker loads the core only from the app's own origin
// (never a CDN), refuses wasm and language data whose SHA-256 is not the vendored one,
// sends nothing anywhere but back to the page, and writes no logs.
import { ocrError } from '../ocr';
import { TesseractWasmSession, type TesseractCoreFactory } from './tesseract-wasm';
import { handlePrepare } from './prepare-worker';
import { isLocalScriptUrl, type FromWorker, type ToWorker } from './worker-protocol';

interface WorkerScope {
  location: { href: string };
  importScripts(url: string): void;
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (e: { data: ToWorker }) => void): void;
  TesseractCore?: TesseractCoreFactory;
}

export function installTesseractWorker(scope: WorkerScope): void {
  let session: TesseractWasmSession | null = null;
  scope.addEventListener('message', async (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'init') {
      if (session) return scope.postMessage({ type: 'ready' });
      if (typeof msg.coreScriptUrl !== 'string' || !isLocalScriptUrl(msg.coreScriptUrl, scope.location.href)) {
        return scope.postMessage({ type: 'init-error', error: { code: 'invalid', message: 'The text recognition engine must be loaded from the app itself.' } });
      }
      try {
        scope.importScripts(msg.coreScriptUrl);
      } catch {
        return scope.postMessage({ type: 'init-error', error: { code: 'unknown', message: 'Text recognition could not start.', reason: 'engine_unavailable' } });
      }
      if (typeof scope.TesseractCore !== 'function') return scope.postMessage({ type: 'init-error', error: { code: 'unknown', message: 'Text recognition could not start.', reason: 'engine_unavailable' } });
      const created = await TesseractWasmSession.create({ factory: scope.TesseractCore, wasmBinary: new Uint8Array(msg.wasm), langData: new Uint8Array(msg.langData), lang: msg.lang });
      if (!created.ok) return scope.postMessage({ type: 'init-error', error: { code: created.error.code, message: created.error.message, reason: created.error.reason ?? 'engine_unavailable' } });
      session = created.value;
      return scope.postMessage({ type: 'ready' });
    }
    if (msg.type === 'prepare') return handlePrepare(msg, (m, transfer) => scope.postMessage(m, transfer));
    if (msg.type === 'recognize') {
      if (!session) return scope.postMessage({ type: 'result', id: msg.id, result: ocrError('engine_unavailable', 'Text recognition is not ready.') });
      const input = msg.pixels
        ? { pixels: { width: msg.pixels.width, height: msg.pixels.height, channels: msg.pixels.channels, data: new Uint8Array(msg.pixels.data) } }
        : { bytes: new Uint8Array(msg.bytes ?? new ArrayBuffer(0)) };
      const result = await session.recognize(input, msg.psm);
      return scope.postMessage({ type: 'result', id: msg.id, result });
    }
  });
}

// Started automatically when this module is the worker's entry script.
const g = globalThis as unknown as Partial<WorkerScope> & { WorkerGlobalScope?: unknown };
if (typeof g.WorkerGlobalScope !== 'undefined' && typeof g.importScripts === 'function') installTesseractWorker(g as WorkerScope);
