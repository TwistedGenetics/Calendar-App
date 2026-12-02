// Raster primitives for the browser-safe image pipeline. Pure TypeScript on plain
// pixel buffers: no DOM, no canvas, no Node built-ins. Images are untrusted input:
// sizes are checked before anything is allocated.
import { err, ok } from '@synclife/contracts';
import type { Result } from '@synclife/contracts';

/** 8-bit RGBA, row-major, 4 bytes per pixel (ImageData layout). */
export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

/** 8-bit grey, row-major, 1 byte per pixel. 0 = black, 255 = white. */
export interface GrayImage {
  width: number;
  height: number;
  data: Uint8Array;
}

/** Largest image the pipeline accepts (pixels). Larger photos are refused before decoding where possible. */
export const MAX_INPUT_PIXELS = 50_000_000;
export const MAX_SIDE = 20_000;

export function checkDimensions(width: number, height: number): Result<void> {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 8 || height < 8) return err('invalid', 'The image is too small to be a rota.');
  if (width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_INPUT_PIXELS) return err('invalid', 'The image is too large (more than 50 megapixels).');
  return ok(undefined);
}

export function validateRgba(img: unknown): Result<RgbaImage> {
  const i = img as Partial<RgbaImage> | null;
  if (!i || typeof i !== 'object' || !(i.data instanceof Uint8Array || i.data instanceof Uint8ClampedArray)) return err('invalid', 'The decoded image is not valid.');
  const dims = checkDimensions(i.width as number, i.height as number);
  if (!dims.ok) return dims;
  if (i.data.length !== (i.width as number) * (i.height as number) * 4) return err('invalid', 'The decoded image is not valid.');
  return ok(i as RgbaImage);
}

export function createGray(width: number, height: number, fill = 255): GrayImage {
  const data = new Uint8Array(width * height);
  if (fill) data.fill(fill);
  return { width, height, data };
}

/** Rec. 601 luma; transparent pixels are composited on white (screenshots, PNG exports). */
export function grayOf(img: RgbaImage): GrayImage {
  const { width, height, data } = img;
  const out = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    const a = data[p + 3]!;
    const y = (data[p]! * 299 + data[p + 1]! * 587 + data[p + 2]! * 114) / 1000;
    out[i] = a === 255 ? y : (y * a + 255 * (255 - a)) / 255;
  }
  return { width, height, data: out };
}

export function rgbaOfGray(g: GrayImage): RgbaImage {
  const data = new Uint8ClampedArray(g.width * g.height * 4);
  for (let i = 0, p = 0; i < g.data.length; i++, p += 4) {
    const v = g.data[i]!;
    data[p] = v;
    data[p + 1] = v;
    data[p + 2] = v;
    data[p + 3] = 255;
  }
  return { width: g.width, height: g.height, data };
}

/** Summed-area tables (float64 so sums of squares do not overflow). Size (w+1)*(h+1). */
export function integralImages(g: GrayImage, squares = true): { sum: Float64Array; sq: Float64Array | null; stride: number } {
  const { width: w, height: h, data } = g;
  const stride = w + 1;
  const sum = new Float64Array(stride * (h + 1));
  const sq = squares ? new Float64Array(stride * (h + 1)) : null;
  for (let y = 0; y < h; y++) {
    let rs = 0;
    let rq = 0;
    const row = y * w;
    const o = (y + 1) * stride;
    for (let x = 0; x < w; x++) {
      const v = data[row + x]!;
      rs += v;
      sum[o + x + 1] = sum[o - stride + x + 1]! + rs;
      if (sq) {
        rq += v * v;
        sq[o + x + 1] = sq[o - stride + x + 1]! + rq;
      }
    }
  }
  return { sum, sq, stride };
}

const rect = (t: Float64Array, stride: number, x0: number, y0: number, x1: number, y1: number) =>
  t[y1 * stride + x1]! - t[y0 * stride + x1]! - t[y1 * stride + x0]! + t[y0 * stride + x0]!;

/** Mean filter with a (2r+1)^2 window, clamped at the borders. */
export function boxBlur(g: GrayImage, r: number): GrayImage {
  if (r < 1) return { ...g, data: g.data.slice() };
  const { width: w, height: h } = g;
  const { sum, stride } = integralImages(g, false);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w, x + r + 1);
      out[y * w + x] = rect(sum, stride, x0, y0, x1, y1) / ((x1 - x0) * (y1 - y0));
    }
  }
  return { width: w, height: h, data: out };
}

export { rect as integralRect };

/** Area-average resize (downscale) or bilinear (upscale) to an exact size. */
export function resizeGray(g: GrayImage, width: number, height: number): GrayImage {
  width = Math.max(1, Math.round(width));
  height = Math.max(1, Math.round(height));
  if (width === g.width && height === g.height) return { ...g, data: g.data.slice() };
  const out = new Uint8Array(width * height);
  const sx = g.width / width;
  const sy = g.height / height;
  if (sx >= 1 && sy >= 1) {
    const { sum, stride } = integralImages(g, false);
    for (let y = 0; y < height; y++) {
      const y0 = Math.floor(y * sy);
      const y1 = Math.max(y0 + 1, Math.min(g.height, Math.floor((y + 1) * sy)));
      for (let x = 0; x < width; x++) {
        const x0 = Math.floor(x * sx);
        const x1 = Math.max(x0 + 1, Math.min(g.width, Math.floor((x + 1) * sx)));
        out[y * width + x] = rect(sum, stride, x0, y0, x1, y1) / ((x1 - x0) * (y1 - y0));
      }
    }
    return { width, height, data: out };
  }
  for (let y = 0; y < height; y++) {
    const fy = Math.min(g.height - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    for (let x = 0; x < width; x++) {
      const fx = Math.min(g.width - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      out[y * width + x] = sampleBilinear(g, fx, fy, 255);
    }
  }
  return { width, height, data: out };
}

/** Bilinear sample at a real position; outside the image returns `fill`. */
export function sampleBilinear(g: GrayImage, fx: number, fy: number, fill: number): number {
  if (fx < -0.5 || fy < -0.5 || fx > g.width - 0.5 || fy > g.height - 0.5) return fill;
  const x0 = Math.max(0, Math.min(g.width - 1, Math.floor(fx)));
  const y0 = Math.max(0, Math.min(g.height - 1, Math.floor(fy)));
  const x1 = Math.min(g.width - 1, x0 + 1);
  const y1 = Math.min(g.height - 1, y0 + 1);
  const ax = Math.max(0, Math.min(1, fx - x0));
  const ay = Math.max(0, Math.min(1, fy - y0));
  const d = g.data;
  const w = g.width;
  const top = d[y0 * w + x0]! * (1 - ax) + d[y0 * w + x1]! * ax;
  const bottom = d[y1 * w + x0]! * (1 - ax) + d[y1 * w + x1]! * ax;
  return top * (1 - ay) + bottom * ay;
}

export function histogram(g: GrayImage): Uint32Array {
  const h = new Uint32Array(256);
  for (let i = 0; i < g.data.length; i++) h[g.data[i]!]!++;
  return h;
}

export function percentile(hist: Uint32Array, total: number, p: number): number {
  const target = total * p;
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v]!;
    if (acc >= target) return v;
  }
  return 255;
}

/** Crops to a rectangle (clamped to the image). */
export function cropGray(g: GrayImage, x0: number, y0: number, x1: number, y1: number): GrayImage {
  x0 = Math.max(0, Math.floor(x0));
  y0 = Math.max(0, Math.floor(y0));
  x1 = Math.min(g.width, Math.ceil(x1));
  y1 = Math.min(g.height, Math.ceil(y1));
  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) out.set(g.data.subarray((y0 + y) * g.width + x0, (y0 + y) * g.width + x0 + w), y * w);
  return { width: w, height: h, data: out };
}
