// Image decoding is a platform service: the browser, WebView or Electron renderer
// decodes with its own codecs (createImageBitmap + canvas). Node tests and the
// benchmark inject their own decoder. Untrusted images are bounded three ways:
//  1. the header size is checked before any pixel is decoded (decompression bombs);
//  2. the decoded size must agree with the header, and photos above the decoded-pixel
//     budget are scaled down by the browser (createImageBitmap resize) before any pixel is
//     read into JavaScript memory;
//  3. decoding has a time budget; a decode that overruns is abandoned (its bitmap is
//     released when it arrives) and reported as `image_timeout`.
import { ok } from '@synclife/contracts';
import type { Result } from '@synclife/contracts';
import { imageDimensions } from './codec';
import { checkSize, decodeTarget, DEFAULT_IMAGE_LIMITS, imageError, type ImageLimits } from './limits';
import { validateRgba, type RgbaImage } from './raster';

export interface DecodeOptions {
  /** Scale down (aspect kept) while decoding so the result has at most this many pixels. */
  maxPixels?: number;
  /** Give up after this long (ms). */
  timeoutMs?: number;
  /** Size budget for the header check. */
  limits?: Pick<ImageLimits, 'maxInputPixels' | 'maxSide'>;
}

export interface ImageDecoder {
  readonly name: string;
  /** Decodes PNG/JPEG/WebP (EXIF orientation applied) to RGBA pixels, within `options`. */
  decode(bytes: Uint8Array, mimeType: string, options?: DecodeOptions): Promise<Result<RgbaImage>>;
}

/** Header size within `limits`; images whose size cannot be read from the header are refused. */
export function checkImageHeader(bytes: Uint8Array, mimeType: string, limits: Pick<ImageLimits, 'maxInputPixels' | 'maxSide'> = DEFAULT_IMAGE_LIMITS): Result<{ width: number; height: number }> {
  const dims = imageDimensions(bytes, mimeType);
  if (!dims) return imageError('image_unreadable', 'The image could not be read.');
  const size = checkSize(dims.width, dims.height, limits);
  return size.ok ? ok(dims) : size;
}

interface CanvasLike {
  getContext(type: '2d', options?: unknown): {
    drawImage(image: unknown, x: number, y: number): void;
    getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray; width: number; height: number };
  } | null;
  width: number;
  height: number;
}

interface BitmapLike {
  width: number;
  height: number;
  close(): void;
}

/** Resolves with the promise's value, or with `onTimeout()` after `ms`; a late value is passed to `late`. */
function withTimeout<T, U>(p: Promise<T>, ms: number, onTimeout: () => U, late: (v: T) => void): Promise<T | U> {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      done = true;
      resolve(onTimeout());
    }, ms);
    p.then(
      (v) => {
        if (done) return late(v);
        done = true;
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/**
 * Decoder for browsers, WebViews (Capacitor) and the Electron renderer, in a window or a
 * worker: createImageBitmap applies EXIF orientation (and scales while decoding when the
 * photo exceeds the pixel budget); OffscreenCanvas (or a detached canvas element) reads
 * the pixels. Nothing leaves the device.
 */
export function createCanvasImageDecoder(defaults: DecodeOptions = {}): ImageDecoder {
  return {
    name: 'canvas',
    async decode(bytes, mimeType, options = {}) {
      const o = { ...defaults, ...options };
      const limits = o.limits ?? DEFAULT_IMAGE_LIMITS;
      const header = checkImageHeader(bytes, mimeType, limits);
      if (!header.ok) return header;
      const g = globalThis as unknown as {
        createImageBitmap?: (b: Blob, o?: unknown) => Promise<BitmapLike>;
        OffscreenCanvas?: new (w: number, h: number) => CanvasLike;
        document?: { createElement(tag: 'canvas'): CanvasLike };
      };
      if (typeof g.createImageBitmap !== 'function') return imageError('image_unreadable', 'Image decoding is not available on this device.');
      const timeoutMs = o.timeoutMs ?? DEFAULT_IMAGE_LIMITS.decodeTimeoutMs;
      const started = Date.now();
      const maxPixels = o.maxPixels ?? DEFAULT_IMAGE_LIMITS.maxDecodedPixels;
      let decoded: BitmapLike | 'timeout';
      try {
        // Step 1: decode with EXIF orientation applied (browser memory, not JavaScript's).
        decoded = await withTimeout(g.createImageBitmap(new Blob([bytes as BlobPart], { type: mimeType }), { imageOrientation: 'from-image' }), timeoutMs, () => 'timeout' as const, (late) => late.close());
      } catch {
        return imageError('image_unreadable', 'The image could not be read.');
      }
      if (decoded === 'timeout') return imageError('image_timeout', 'The image took too long to open.');
      // The decoded size must agree with the header (sides may swap with EXIF orientation).
      const hw = header.value.width;
      const hh = header.value.height;
      if (!((decoded.width === hw && decoded.height === hh) || (decoded.width === hh && decoded.height === hw))) {
        decoded.close();
        return imageError('image_unreadable', 'The image does not match its own header.');
      }
      // Step 2: photos above the pixel budget are scaled down before any pixel reaches JavaScript.
      const target = decodeTarget(decoded.width, decoded.height, maxPixels);
      if (target.scaled) {
        const full = decoded;
        try {
          const resized = await withTimeout(
            g.createImageBitmap(full as unknown as Blob, { resizeWidth: target.width, resizeHeight: target.height, resizeQuality: 'high' }),
            Math.max(1, timeoutMs - (Date.now() - started)),
            () => 'timeout' as const,
            (late) => late.close(),
          );
          if (resized === 'timeout') return imageError('image_timeout', 'The image took too long to open.');
          decoded = resized;
        } catch {
          return imageError('image_unreadable', 'The image could not be read.');
        } finally {
          full.close();
        }
      }
      const bitmap = decoded;
      try {
        const w = bitmap.width;
        const h = bitmap.height;
        // A decoder that ignored the requested size is not trusted with the budget.
        if (w !== target.width || h !== target.height || w * h > maxPixels) return imageError('image_too_large', 'The image could not be reduced to a safe size.');
        const canvas: CanvasLike | undefined = g.OffscreenCanvas ? new g.OffscreenCanvas(w, h) : g.document?.createElement('canvas');
        if (!canvas) return imageError('image_unreadable', 'Image decoding is not available on this device.');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return imageError('image_unreadable', 'Image decoding is not available on this device.');
        ctx.drawImage(bitmap, 0, 0);
        const data = ctx.getImageData(0, 0, w, h);
        return validateRgba({ width: data.width, height: data.height, data: data.data }, limits);
      } catch {
        return imageError('image_unreadable', 'The image could not be read.');
      } finally {
        bitmap.close();
      }
    },
  };
}
