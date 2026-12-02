// Messages between the main-thread engine (tesseract-worker-client.ts) and the OCR worker
// (tesseract-worker.ts). Pixels and files travel as transferable ArrayBuffers.
import type { ContractError, OcrDocument, Result } from '@synclife/contracts';

export type ToWorker =
  | { type: 'init'; coreScriptUrl: string; wasm: ArrayBuffer; langData: ArrayBuffer; lang: string }
  | { type: 'recognize'; id: number; psm: number; pixels?: { width: number; height: number; channels: 1 | 4; data: ArrayBuffer }; bytes?: ArrayBuffer };

export type FromWorker =
  | { type: 'ready' }
  | { type: 'init-error'; error: Omit<ContractError, 'current'> }
  | { type: 'result'; id: number; result: Result<OcrDocument> };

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
