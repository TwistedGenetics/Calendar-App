// Image decoding is a platform service: the browser, WebView or Electron renderer
// decodes with its own codecs (createImageBitmap + canvas). Node tests and the
// benchmark inject their own decoder. Header dimensions are checked first so a
// decompression bomb is refused before any pixel is decoded.
import { err, ok } from '@synclife/contracts';
import type { Result } from '@synclife/contracts';
import { imageDimensions } from './codec';
import { checkDimensions, validateRgba, type RgbaImage } from './raster';

export interface ImageDecoder {
  readonly name: string;
  /** Decodes PNG/JPEG/WebP (EXIF orientation applied) to RGBA pixels. */
  decode(bytes: Uint8Array, mimeType: string): Promise<Result<RgbaImage>>;
}

/** Refuses images whose header declares a size outside the pipeline's limits. */
export function checkImageHeader(bytes: Uint8Array, mimeType: string): Result<void> {
  const dims = imageDimensions(bytes, mimeType);
  if (!dims) return mimeType === 'image/tiff' ? ok(undefined) : err('invalid', 'The image could not be read.');
  return checkDimensions(dims.width, dims.height);
}

interface CanvasLike {
  getContext(type: '2d', options?: unknown): {
    drawImage(image: unknown, x: number, y: number): void;
    getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray; width: number; height: number };
  } | null;
  width: number;
  height: number;
}

/**
 * Decoder for browsers, WebViews (Capacitor) and the Electron renderer, in a window or
 * a worker: createImageBitmap applies EXIF orientation; OffscreenCanvas (or a detached
 * canvas element) reads the pixels. Nothing leaves the device.
 */
export function createCanvasImageDecoder(): ImageDecoder {
  return {
    name: 'canvas',
    async decode(bytes, mimeType) {
      const header = checkImageHeader(bytes, mimeType);
      if (!header.ok) return header;
      const g = globalThis as unknown as {
        createImageBitmap?: (b: Blob, o?: unknown) => Promise<{ width: number; height: number; close(): void }>;
        OffscreenCanvas?: new (w: number, h: number) => CanvasLike;
        document?: { createElement(tag: 'canvas'): CanvasLike };
      };
      if (typeof g.createImageBitmap !== 'function') return err('invalid', 'Image decoding is not available on this device.');
      let bitmap: { width: number; height: number; close(): void };
      try {
        bitmap = await g.createImageBitmap(new Blob([bytes as BlobPart], { type: mimeType }), { imageOrientation: 'from-image' });
      } catch {
        return err('invalid', 'The image could not be read.');
      }
      try {
        const size = checkDimensions(bitmap.width, bitmap.height);
        if (!size.ok) return size;
        const canvas: CanvasLike | undefined = g.OffscreenCanvas ? new g.OffscreenCanvas(bitmap.width, bitmap.height) : g.document?.createElement('canvas');
        if (!canvas) return err('invalid', 'Image decoding is not available on this device.');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return err('invalid', 'Image decoding is not available on this device.');
        ctx.drawImage(bitmap, 0, 0);
        const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
        return validateRgba({ width: data.width, height: data.height, data: data.data });
      } catch {
        return err('invalid', 'The image could not be read.');
      } finally {
        bitmap.close();
      }
    },
  };
}
