// Photo preparation (decode + preprocess) behind one interface, so it can run in a worker
// (ISS-050) or, where no worker is available, on the calling thread in short steps.
import { err } from '@synclife/contracts';
import type { Result } from '@synclife/contracts';
import type { ImageDecoder } from './decode';
import type { TransformStep } from './geometry';
import { checkSize, defaultClock, expired, imageError, type Clock, type Deadline, type ImageLimits } from './limits';
import { preprocessRotaAsync, type PreprocessOptions, type PreprocessReport } from './pipeline';
import type { GrayImage, RgbaImage } from './raster';

export interface PreparedPage {
  image: GrayImage;
  report: PreprocessReport;
  /** Output -> photo point map as data (apply with applySteps). */
  transforms: TransformStep[];
}

export interface PrepareRequest {
  bytes: Uint8Array;
  mimeType: string;
  preprocess: Omit<PreprocessOptions, 'deadline'>;
  limits: ImageLimits;
  signal?: AbortSignal;
}

export interface ImagePreparer {
  readonly name: string;
  /** True when decoding and preprocessing do not run on the calling thread. */
  readonly offMainThread: boolean;
  prepare(request: PrepareRequest): Promise<Result<PreparedPage>>;
  dispose?(): Promise<void>;
}

export const cancelled = () => err('unknown', 'Reading the rota was cancelled.', { reason: 'cancelled' });

/** Gives way to the event loop (rendering and input) between steps. */
export const macrotask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Decode and preprocess on the calling thread, giving way between pipeline steps so the page
 * can paint and react (and cancelling at the next step). The fallback where no worker exists.
 */
export function createInThreadPreparer(decoder: ImageDecoder, options: { clock?: Clock; pause?: () => Promise<void> } = {}): ImagePreparer {
  const clock = options.clock ?? defaultClock;
  return {
    name: `in-thread (${decoder.name})`,
    offMainThread: false,
    async prepare(req) {
      if (req.signal?.aborted) return cancelled();
      const deadline: Deadline = { at: clock() + req.limits.prepareTimeoutMs, now: clock };
      let decoded: Result<RgbaImage>;
      try {
        decoded = await decoder.decode(req.bytes, req.mimeType, { maxPixels: req.limits.maxDecodedPixels, timeoutMs: req.limits.decodeTimeoutMs, limits: req.limits });
      } catch {
        return imageError('image_unreadable', 'The image could not be read.');
      }
      if (req.signal?.aborted) return cancelled();
      if (!decoded.ok) return decoded.error.reason ? decoded : imageError('image_unreadable', 'The image could not be read.');
      const fits = checkSize(decoded.value.width, decoded.value.height, req.limits);
      if (!fits.ok) return fits;
      if (expired(deadline)) return imageError('image_timeout', 'Preparing the image took too long.');
      const pre = await preprocessRotaAsync(
        decoded.value,
        { maxWorkingPixels: req.limits.maxDecodedPixels, ...req.preprocess, deadline },
        { pause: options.pause ?? macrotask, ...(req.signal ? { signal: req.signal } : {}) },
      );
      if (!pre.ok) return pre;
      return { ok: true, value: { image: pre.value.image, report: pre.value.report, transforms: pre.value.transforms } };
    },
  };
}
