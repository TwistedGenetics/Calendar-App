// TEST BUILD ONLY. Never imported by src/: the e2e script (scripts/e2e.mjs) bundles
// tests/e2e/ocr-entry.ts into apps/ui/test-results/e2e-ocr/ and serves it under
// /__e2e-ocr/. The shipped dist/app.js does not contain this file, and the e2e run
// checks that it doesn't.
//
// Registers a fake on-device OcrEngine the way a shell does (registerOcrEngine) and
// counts object URLs, so the e2e can check that photos are released after review.
import { err, ok } from '@synclife/contracts';
import type { OcrDocument, Result } from '@synclife/contracts';
import type { OcrEngine } from '@synclife/rota-import';
import { sampleRota } from '../../src/data/sampleRota';
import { registerOcrEngine } from '../../src/services/rota';

type Mode = 'sample' | 'hold' | 'hang' | 'unavailable' | 'invalid' | 'engine-timeout';

const live = new Set<string>();
const control = {
  mode: 'sample' as Mode,
  calls: 0,
  aborted: 0,
  /** The last image arrived as preprocessed pixels (the platform's canvas decoder ran first). */
  preprocessed: false,
  release: null as null | (() => void),
  liveUrls: () => live.size,
  /** ISS-050: workers the page started (URLs), photos sent to them to prepare, workers terminated. */
  workers: [] as string[],
  prepares: 0,
  terminated: 0,
  /** Hold photos sent for preparation (the worker never answers), so Cancel can be tested mid-way. */
  holdPrepare: false,
};
(window as unknown as { __synclifeE2E: { ocr: typeof control } }).__synclifeE2E = { ocr: control };

// Watches the real rota-ocr-worker.js the app starts to prepare photos (it runs unchanged).
const RealWorker = window.Worker;
class WatchedWorker extends RealWorker {
  constructor(url: string | URL, options?: WorkerOptions) {
    super(url, options);
    control.workers.push(new URL(String(url), location.href).href);
  }
  override postMessage(message: unknown, transfer?: Transferable[] | StructuredSerializeOptions): void {
    if ((message as { type?: string } | null)?.type === 'prepare') {
      control.prepares++;
      if (control.holdPrepare) return;
    }
    super.postMessage(message, transfer as Transferable[]);
  }
  override terminate(): void {
    control.terminated++;
    super.terminate();
  }
}
window.Worker = WatchedWorker;

const create = URL.createObjectURL.bind(URL);
const revoke = URL.revokeObjectURL.bind(URL);
URL.createObjectURL = (obj: Blob | MediaSource) => {
  const url = create(obj);
  live.add(url);
  return url;
};
URL.revokeObjectURL = (url: string) => {
  live.delete(url);
  revoke(url);
};

const document = (): OcrDocument => sampleRota(new Date(), 'first', 'Jamie').document;

const engine: OcrEngine = {
  name: 'e2e-fake-ocr (test build)',
  acceptsPixels: true,
  recognize(image, options = {}): Promise<Result<OcrDocument>> {
    control.calls++;
    control.preprocessed = options.preprocessed === true && !!image.pixels;
    const signal = options.signal;
    return new Promise((resolve) => {
      const onAbort = () => {
        control.aborted++;
        resolve(err('unknown', 'Text recognition was cancelled.', { reason: 'cancelled' }));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      switch (control.mode) {
        case 'sample':
          return resolve(ok(document()));
        case 'hold':
          control.release = () => resolve(ok(document()));
          return;
        case 'hang':
          return;
        case 'unavailable':
          return resolve(err('unknown', 'Text recognition could not start.', { reason: 'engine_unavailable' }));
        case 'invalid':
          return resolve(err('invalid', 'The image could not be read.', { reason: 'unreadable_image' }));
        case 'engine-timeout':
          return resolve(err('unknown', 'Text recognition took too long.', { reason: 'timeout' }));
      }
    });
  },
};

registerOcrEngine(engine);
