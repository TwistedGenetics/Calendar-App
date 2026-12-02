// Main-thread OcrEngine that runs the WebAssembly Tesseract in a Web Worker, so the
// page stays responsive. The host creates the worker from its bundled worker script and
// supplies the vendored files from its own bundle (no network, no CDN).
import { err } from '@synclife/contracts';
import type { OcrDocument, Result } from '@synclife/contracts';
import type { OcrEngine, OcrImage, OcrRecognizeOptions } from '../ocr';
import { ocrError, ocrReasonOf, validateOcrDocument } from '../ocr';
import { PSM_SINGLE_BLOCK, PSM_SINGLE_COLUMN } from './tesseract-wasm';
import { VENDORED_TESSERACT } from './vendor-manifest';
import type { FromWorker, ToWorker } from './worker-protocol';

export interface WorkerLike {
  postMessage(message: ToWorker, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (e: { data: FromWorker }) => void): void;
  addEventListener(type: 'error', listener: (e: unknown) => void): void;
  terminate(): void;
}

export interface TesseractWorkerEngineOptions {
  /** Creates a worker running the bundled tesseract-worker script, e.g. `() => new Worker('/ocr/rota-ocr-worker.js')`. */
  createWorker: () => WorkerLike;
  /** URL of the vendored tesseract-core-*.js as served by the app (same origin as the worker). */
  coreScriptUrl: string;
  /** Bytes of the matching tesseract-core-*.wasm and of eng.traineddata, read from the app bundle. */
  loadWasm: () => Promise<Uint8Array>;
  loadLangData: () => Promise<Uint8Array>;
  lang?: string;
  psm?: number;
  psmPreprocessed?: number;
  /** Per-image limit. Default 120 s; the worker is terminated after it. */
  timeoutMs?: number;
}

const copyBuffer = (data: Uint8Array | Uint8ClampedArray): ArrayBuffer => {
  const out = new Uint8Array(data.length);
  out.set(data);
  return out.buffer;
};

export function createTesseractWorkerEngine(options: TesseractWorkerEngineOptions): OcrEngine {
  let worker: WorkerLike | null = null;
  let ready: Promise<Result<WorkerLike>> | null = null;
  let nextId = 1;
  const pending = new Map<number, (r: Result<OcrDocument>) => void>();

  const reset = () => {
    worker?.terminate();
    worker = null;
    ready = null;
    for (const resolve of pending.values()) resolve(ocrError('engine_failed', 'Text recognition stopped.'));
    pending.clear();
  };

  const start = (): Promise<Result<WorkerLike>> =>
    (ready ??= (async () => {
      let wasm: Uint8Array;
      let langData: Uint8Array;
      try {
        [wasm, langData] = await Promise.all([options.loadWasm(), options.loadLangData()]);
      } catch {
        return ocrError('engine_unavailable', 'Text recognition could not start.');
      }
      let w: WorkerLike;
      try {
        w = options.createWorker();
      } catch {
        return ocrError('engine_unavailable', 'Text recognition could not start.');
      }
      worker = w;
      return new Promise<Result<WorkerLike>>((resolve) => {
        w.addEventListener('message', (e) => {
          const m = e.data;
          if (m.type === 'ready') resolve({ ok: true, value: w });
          else if (m.type === 'init-error') resolve(err(m.error.code, m.error.message, { reason: ocrReasonOf(m.error, 'engine_unavailable') }));
          else if (m.type === 'result') {
            const done = pending.get(m.id);
            pending.delete(m.id);
            done?.(m.result);
          }
        });
        w.addEventListener('error', () => {
          resolve(ocrError('engine_unavailable', 'Text recognition could not start.'));
          reset();
        });
        const wasmBuf = copyBuffer(wasm);
        const langBuf = copyBuffer(langData);
        w.postMessage({ type: 'init', coreScriptUrl: options.coreScriptUrl, wasm: wasmBuf, langData: langBuf, lang: options.lang ?? 'eng' }, [wasmBuf, langBuf]);
      });
    })());

  return {
    name: `tesseract-wasm-worker ${VENDORED_TESSERACT.version}`,
    acceptsPixels: true,
    async recognize(image: OcrImage, opts: OcrRecognizeOptions = {}) {
      if (opts.signal?.aborted) return ocrError('cancelled', 'Text recognition was cancelled.');
      const started = await start();
      if (!started.ok) {
        reset();
        return started;
      }
      const w = started.value;
      const id = nextId++;
      const psm = opts.preprocessed ? (options.psmPreprocessed ?? PSM_SINGLE_BLOCK) : (options.psm ?? PSM_SINGLE_COLUMN);
      const result = await new Promise<Result<OcrDocument>>((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve(ocrError('timeout', 'Text recognition took too long.'));
          reset();
        }, options.timeoutMs ?? 120_000);
        const finish = (r: Result<OcrDocument>) => {
          clearTimeout(timer);
          resolve(r);
        };
        pending.set(id, finish);
        opts.signal?.addEventListener(
          'abort',
          () => {
            if (!pending.has(id)) return; // already finished
            pending.delete(id);
            finish(ocrError('cancelled', 'Text recognition was cancelled.'));
            reset(); // a running WebAssembly call can only be stopped with the worker
          },
          { once: true },
        );
        if (image.pixels) {
          const data = copyBuffer(image.pixels.data);
          w.postMessage({ type: 'recognize', id, psm, pixels: { width: image.pixels.width, height: image.pixels.height, channels: image.pixels.channels, data } }, [data]);
        } else {
          const bytes = copyBuffer(image.bytes);
          w.postMessage({ type: 'recognize', id, psm, bytes }, [bytes]);
        }
      });
      // The worker's output is untrusted until validated here.
      return result.ok ? validateOcrDocument(result.value) : result;
    },
    async dispose() {
      reset();
    },
  };
}
