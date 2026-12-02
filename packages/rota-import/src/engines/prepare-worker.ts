// Worker side of photo preparation: decode (createImageBitmap + OffscreenCanvas, inside the
// worker) or take RGBA decoded by the page, then preprocess, all within the image budgets.
// The result goes back with its pixel buffer transferred, not copied. Nothing is logged.
import { err, ok } from '@synclife/contracts';
import type { Result } from '@synclife/contracts';
import { createCanvasImageDecoder } from '../image/decode';
import { checkSize, expired, imageError, resolveLimits, type Deadline } from '../image/limits';
import { preprocessRota } from '../image/pipeline';
import { validateRgba, type RgbaImage } from '../image/raster';
import type { FromWorker, PreparedMessage, ToWorker } from './worker-protocol';

/** Reason returned when this worker cannot decode by itself (no OffscreenCanvas): the page decodes and sends RGBA. */
export const DECODE_UNAVAILABLE = 'worker_decode_unavailable';

export function workerCanDecode(): boolean {
  const g = globalThis as { createImageBitmap?: unknown; OffscreenCanvas?: unknown };
  return typeof g.createImageBitmap === 'function' && typeof g.OffscreenCanvas === 'function';
}

export async function handlePrepare(msg: Extract<ToWorker, { type: 'prepare' }>, post: (m: FromWorker, transfer?: Transferable[]) => void): Promise<void> {
  const reply = (result: Result<PreparedMessage>) =>
    result.ok ? post({ type: 'prepared', id: msg.id, result }, [result.value.image.data]) : post({ type: 'prepared', id: msg.id, result });
  try {
    const limits = resolveLimits(msg.limits);
    const clock = () => performance.now();
    const deadline: Deadline = { at: clock() + limits.prepareTimeoutMs, now: clock };
    let rgba: RgbaImage;
    if (msg.rgba) {
      const v = validateRgba({ width: msg.rgba.width, height: msg.rgba.height, data: new Uint8ClampedArray(msg.rgba.data) }, limits);
      if (!v.ok) return reply(v);
      rgba = v.value;
    } else {
      if (!workerCanDecode()) return reply(err('invalid', 'This worker cannot decode images.', { reason: DECODE_UNAVAILABLE }));
      const bytes = new Uint8Array(msg.bytes ?? new ArrayBuffer(0));
      const decoded = await createCanvasImageDecoder().decode(bytes, String(msg.mimeType ?? ''), { maxPixels: limits.maxDecodedPixels, timeoutMs: limits.decodeTimeoutMs, limits });
      if (!decoded.ok) return reply(decoded.error.reason ? decoded : imageError('image_unreadable', 'The image could not be read.'));
      rgba = decoded.value;
    }
    const fits = checkSize(rgba.width, rgba.height, limits);
    if (!fits.ok) return reply(fits);
    if (expired(deadline)) return reply(imageError('image_timeout', 'Preparing the image took too long.'));
    const pre = preprocessRota(rgba, { maxWorkingPixels: limits.maxDecodedPixels, ...msg.options, deadline });
    if (!pre.ok) return reply(pre);
    const image = pre.value.image;
    // A view on a larger buffer is copied once so the transfer carries exactly the image.
    const data = image.data.byteOffset === 0 && image.data.byteLength === image.data.buffer.byteLength ? image.data.buffer : image.data.slice().buffer;
    return reply(ok({ image: { width: image.width, height: image.height, data: data as ArrayBuffer }, report: pre.value.report, transforms: pre.value.transforms }));
  } catch {
    return reply(imageError('image_unreadable', 'The image could not be prepared.'));
  }
}
