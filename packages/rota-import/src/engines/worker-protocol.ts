// Messages between the main thread (tesseract-worker-client.ts, image/preparer.ts) and the
// worker script (tesseract-worker.ts), which both reads text and prepares photos. Pixels and
// files travel as transferable ArrayBuffers.
import type { ContractError, OcrDocument, Result } from '@synclife/contracts';
import type { TransformStep } from '../image/geometry';
import type { ImageLimits } from '../image/limits';
import type { PreprocessOptions, PreprocessReport } from '../image/pipeline';

/** Preprocessing options that can cross the boundary (the deadline is rebuilt in the worker). */
export type PrepareOptions = Omit<PreprocessOptions, 'deadline'>;

export interface PreparedMessage {
  image: { width: number; height: number; data: ArrayBuffer };
  report: PreprocessReport;
  transforms: TransformStep[];
}

export type ToWorker =
  | { type: 'init'; coreScriptUrl: string; wasm: ArrayBuffer; langData: ArrayBuffer; lang: string }
  | { type: 'recognize'; id: number; psm: number; pixels?: { width: number; height: number; channels: 1 | 4; data: ArrayBuffer }; bytes?: ArrayBuffer }
  /** Decode (when `bytes`) or take `rgba`, then preprocess, within `limits`. */
  | { type: 'prepare'; id: number; bytes?: ArrayBuffer; mimeType?: string; rgba?: { width: number; height: number; data: ArrayBuffer }; limits: ImageLimits; options: PrepareOptions };

export type FromWorker =
  | { type: 'ready' }
  | { type: 'init-error'; error: Omit<ContractError, 'current'> }
  | { type: 'result'; id: number; result: Result<OcrDocument> }
  | { type: 'prepared'; id: number; result: Result<PreparedMessage> };

/** True when `url` may be loaded by the worker: same origin as the worker, or both local files. */
export function isLocalScriptUrl(url: string, base: string): boolean {
  try {
    const target = new URL(url, base);
    const self = new URL(base);
    if (target.protocol !== self.protocol) return false;
    if (target.protocol === 'file:') return true;
    if (target.protocol === 'http:' || target.protocol === 'https:') return target.origin === self.origin;
    // App schemes (Capacitor, Electron custom protocols): same scheme and host.
    if (target.protocol === 'capacitor:' || target.protocol === 'app:') return target.host === self.host && target.host !== '';
    return false;
  } catch {
    return false;
  }
}
