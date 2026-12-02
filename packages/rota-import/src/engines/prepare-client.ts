// Main-thread client for photo preparation in a worker (ISS-050). The page hands over the
// encoded photo (transferred), the worker decodes it with createImageBitmap/OffscreenCanvas,
// straightens and cleans it within the image budgets and transfers the grey page back. Where
// the worker cannot decode (no OffscreenCanvas), the page decodes and transfers RGBA instead.
// Cancelling terminates the worker at once; the next photo starts a new one.
import type { Result } from '@synclife/contracts';
import { createCanvasImageDecoder, type ImageDecoder } from '../image/decode';
import { imageError } from '../image/limits';
import { ocrError } from '../ocr';
import { cancelled, type ImagePreparer, type PreparedPage } from '../image/preparer';
import { DECODE_UNAVAILABLE } from './prepare-worker';
import type { WorkerLike } from './tesseract-worker-client';
import type { PreparedMessage, ToWorker } from './worker-protocol';

export interface WorkerPreparerOptions {
  /** Creates a worker running the bundled worker script (the same rota-ocr-worker.js as OCR). */
  createWorker: () => WorkerLike;
  /** Decoder for the page when the worker cannot decode (default: the canvas decoder). */
  pageDecoder?: ImageDecoder;
}

const copy = (data: Uint8Array | Uint8ClampedArray): ArrayBuffer => {
  const out = new Uint8Array(data.length);
  out.set(data);
  return out.buffer;
};

export function createWorkerPreparer(options: WorkerPreparerOptions): ImagePreparer {
  let worker: WorkerLike | null = null;
  let nextId = 1;
  const pending = new Map<number, (r: Result<PreparedMessage>) => void>();
  let workerDecodes = true;

  const stop = () => {
    worker?.terminate();
    worker = null;
    for (const resolve of pending.values()) resolve(cancelled());
    pending.clear();
  };

  const ensure = (): WorkerLike | null => {
    if (worker) return worker;
    try {
      const w = options.createWorker();
      w.addEventListener('message', (e) => {
        const m = e.data;
        if (m.type !== 'prepared') return;
        const done = pending.get(m.id);
        pending.delete(m.id);
        done?.(m.result);
      });
      w.addEventListener('error', () => stop());
      worker = w;
      return w;
    } catch {
      return null;
    }
  };

  const send = (message: Extract<ToWorker, { type: 'prepare' }>, transfer: Transferable[], signal: AbortSignal | undefined, timeoutMs: number): Promise<Result<PreparedMessage>> => {
    const w = ensure();
    if (!w) return Promise.resolve(ocrError('engine_unavailable', 'Preparing photos is not available on this device.'));
    return new Promise((resolve) => {
      const id = message.id;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (r: Result<PreparedMessage>) => {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(r);
      };
      const onAbort = () => {
        if (!pending.has(id)) return;
        pending.delete(id);
        finish(cancelled());
        stop(); // a running step can only be stopped with the worker
      };
      pending.set(id, finish);
      signal?.addEventListener('abort', onAbort, { once: true });
      // The worker enforces the same budget; this is the backstop if it hangs.
      timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        finish(imageError('timeout', 'Preparing the image took too long.'));
        stop();
      }, timeoutMs + 2_000);
      w.postMessage(message, transfer);
    });
  };

  return {
    name: 'worker',
    offMainThread: true,
    async prepare(req) {
      if (req.signal?.aborted) return cancelled();
      let result: Result<PreparedMessage> | null = null;
      if (workerDecodes) {
        const bytes = copy(req.bytes);
        result = await send({ type: 'prepare', id: nextId++, bytes, mimeType: req.mimeType, limits: req.limits, options: req.preprocess }, [bytes], req.signal, req.limits.prepareTimeoutMs);
        if (!result.ok && result.error.reason === DECODE_UNAVAILABLE) {
          workerDecodes = false;
          result = null;
        }
      }
      if (!result) {
        // The worker cannot decode here: decode on the page (the browser decodes off-thread;
        // reading the pixels is one copy), then preprocess in the worker.
        const decoder = options.pageDecoder ?? createCanvasImageDecoder();
        const decoded = await decoder.decode(req.bytes, req.mimeType, { maxPixels: req.limits.maxDecodedPixels, timeoutMs: req.limits.decodeTimeoutMs, limits: req.limits });
        if (req.signal?.aborted) return cancelled();
        if (!decoded.ok) return decoded;
        const data = copy(decoded.value.data);
        result = await send({ type: 'prepare', id: nextId++, rgba: { width: decoded.value.width, height: decoded.value.height, data }, limits: req.limits, options: req.preprocess }, [data], req.signal, req.limits.prepareTimeoutMs);
      }
      if (!result.ok) return result;
      const v = result.value;
      const data = new Uint8Array(v.image.data);
      if (data.length !== v.image.width * v.image.height) return imageError('unreadable_image', 'The prepared image is not valid.');
      const page: PreparedPage = { image: { width: v.image.width, height: v.image.height, data }, report: v.report, transforms: v.transforms };
      return { ok: true, value: page };
    },
    async dispose() {
      stop();
    },
  };
}

