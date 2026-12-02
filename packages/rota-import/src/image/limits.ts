// Budgets for untrusted images (decompression bombs, huge dimensions, slow decodes).
// Every check returns a typed error whose `reason` is a contract OcrFailureReason (v0.3):
//   image_too_large  header or decoded size beyond the pixel or side budget (`invalid`)
//   image_too_small  smaller than any readable rota (`invalid`)
//   unreadable_image no readable header, or the decoder disagrees with the header (`invalid`)
//   timeout          decoding or preparing the image took longer than allowed (`unknown`)
import { ok } from '@synclife/contracts';
import type { OcrFailureReason, Result } from '@synclife/contracts';
import { ocrError } from '../ocr';

export interface ImageLimits {
  /** Largest image accepted at all, by its header (pixels). Default 50 megapixels. */
  maxInputPixels: number;
  /** Longest side accepted (pixels). Default 20,000. */
  maxSide: number;
  /**
   * Largest decoded image kept in memory (pixels). Larger photos are scaled down while they are
   * decoded (the browser never hands over the full-size RGBA). Default 16 megapixels (64 MB RGBA).
   */
  maxDecodedPixels: number;
  /** Time allowed for decoding. Default 15 s. */
  decodeTimeoutMs: number;
  /** Time allowed for decoding plus preprocessing. Default 30 s. */
  prepareTimeoutMs: number;
}

export const DEFAULT_IMAGE_LIMITS: Readonly<ImageLimits> = Object.freeze({
  maxInputPixels: 50_000_000,
  maxSide: 20_000,
  maxDecodedPixels: 16_000_000,
  decodeTimeoutMs: 15_000,
  prepareTimeoutMs: 30_000,
});

export type ImageErrorReason = Extract<OcrFailureReason, 'image_too_large' | 'image_too_small' | 'unreadable_image' | 'timeout'>;

export const imageError = (reason: ImageErrorReason, message: string): Result<never> => ocrError(reason, message);

export function resolveLimits(partial?: Partial<ImageLimits>): ImageLimits {
  const l = { ...DEFAULT_IMAGE_LIMITS, ...(partial ?? {}) };
  for (const k of Object.keys(DEFAULT_IMAGE_LIMITS) as (keyof ImageLimits)[]) {
    if (!Number.isFinite(l[k]) || l[k] <= 0) l[k] = DEFAULT_IMAGE_LIMITS[k];
  }
  l.maxDecodedPixels = Math.min(l.maxDecodedPixels, l.maxInputPixels);
  return l;
}

/** Width/height within the budget (and large enough to hold a rota). */
export function checkSize(width: number, height: number, limits: Pick<ImageLimits, 'maxInputPixels' | 'maxSide'> = DEFAULT_IMAGE_LIMITS): Result<void> {
  if (!Number.isInteger(width) || !Number.isInteger(height)) return imageError('unreadable_image', 'The image could not be read.');
  if (width < 8 || height < 8) return imageError('image_too_small', 'The image is too small to be a rota.');
  if (width > limits.maxSide || height > limits.maxSide || width * height > limits.maxInputPixels) {
    return imageError('image_too_large', `The image is too large (more than ${Math.round(limits.maxInputPixels / 1_000_000)} megapixels).`);
  }
  return ok(undefined);
}

/** Size to decode to: the header size, scaled down (aspect kept) to fit `maxPixels`. */
export function decodeTarget(width: number, height: number, maxPixels: number): { width: number; height: number; scaled: boolean } {
  if (width * height <= maxPixels) return { width, height, scaled: false };
  const f = Math.sqrt(maxPixels / (width * height));
  return { width: Math.max(1, Math.floor(width * f)), height: Math.max(1, Math.floor(height * f)), scaled: true };
}

export type Clock = () => number;
export const defaultClock: Clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** A deadline that preprocessing checks between steps. */
export interface Deadline {
  at: number;
  now: Clock;
}

export const expired = (d: Deadline | undefined): boolean => !!d && d.now() > d.at;
