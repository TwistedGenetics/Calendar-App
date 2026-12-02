// NODE-ONLY image decoding for tests and the benchmark: a small PNG decoder on
// node:zlib, and an optional sharp-based decoder (JPEG/WebP) when sharp is installed.
// The app decodes with the platform's own codecs (src/image/decode.ts).
import { inflateSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { err, ok } from '@synclife/contracts';
import type { Result } from '@synclife/contracts';
import { checkImageHeader, type DecodeOptions, type ImageDecoder } from '../image/decode';
import { decodeTarget } from '../image/limits';
import { validateRgba, type RgbaImage } from '../image/raster';

const be32 = (b: Uint8Array, o: number) => ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0;

/** Decodes non-interlaced 8/16-bit PNG (grey, RGB, palette, with or without alpha) to RGBA. */
export function decodePng(bytes: Uint8Array, limits?: DecodeOptions['limits']): Result<RgbaImage> {
  try {
    const header = checkImageHeader(bytes, 'image/png', limits);
    if (!header.ok) return header;
    let o = 8;
    let width = 0;
    let height = 0;
    let depth = 8;
    let type = 0;
    let interlace = 0;
    let palette: Uint8Array | null = null;
    let trns: Uint8Array | null = null;
    const idat: Uint8Array[] = [];
    while (o + 8 <= bytes.length) {
      const len = be32(bytes, o);
      const kind = String.fromCharCode(...bytes.subarray(o + 4, o + 8));
      const data = bytes.subarray(o + 8, o + 8 + len);
      if (kind === 'IHDR') {
        width = be32(data, 0);
        height = be32(data, 4);
        depth = data[8]!;
        type = data[9]!;
        interlace = data[12]!;
      } else if (kind === 'PLTE') palette = data;
      else if (kind === 'tRNS') trns = data;
      else if (kind === 'IDAT') idat.push(data);
      else if (kind === 'IEND') break;
      o += 12 + len;
    }
    if (interlace || (depth !== 8 && depth !== 16) || ![0, 2, 3, 4, 6].includes(type)) return err('invalid', 'Unsupported PNG variant.');
    const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type as 0 | 2 | 3 | 4 | 6];
    const bpp = (channels * depth) / 8;
    const stride = width * bpp;
    const raw = inflateSync(Buffer.concat(idat.map((d) => Buffer.from(d))), { maxOutputLength: (stride + 1) * height + 16 });
    if (raw.length < (stride + 1) * height) return err('invalid', 'The image is truncated.');
    const px = new Uint8Array(stride * height);
    for (let y = 0; y < height; y++) {
      const f = raw[y * (stride + 1)]!;
      const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
      const out = px.subarray(y * stride, (y + 1) * stride);
      const up = y ? px.subarray((y - 1) * stride, y * stride) : new Uint8Array(stride);
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? out[x - bpp]! : 0;
        const b = up[x]!;
        const c = x >= bpp ? up[x - bpp]! : 0;
        let v = line[x]!;
        if (f === 1) v += a;
        else if (f === 2) v += b;
        else if (f === 3) v += (a + b) >> 1;
        else if (f === 4) {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        } else if (f !== 0) return err('invalid', 'The image is corrupt.');
        out[x] = v & 0xff;
      }
    }
    const rgba = new Uint8ClampedArray(width * height * 4);
    const step = depth / 8;
    for (let i = 0; i < width * height; i++) {
      const s = (k: number) => px[(i * channels + k) * step]!;
      let r: number, g: number, b: number, a = 255;
      if (type === 0) r = g = b = s(0);
      else if (type === 4) {
        r = g = b = s(0);
        a = s(1);
      } else if (type === 2) {
        r = s(0);
        g = s(1);
        b = s(2);
      } else if (type === 6) {
        r = s(0);
        g = s(1);
        b = s(2);
        a = s(3);
      } else {
        const idx = px[i]!;
        if (!palette || idx * 3 + 2 >= palette.length) return err('invalid', 'The image is corrupt.');
        r = palette[idx * 3]!;
        g = palette[idx * 3 + 1]!;
        b = palette[idx * 3 + 2]!;
        a = trns && idx < trns.length ? trns[idx]! : 255;
      }
      rgba.set([r, g, b, a], i * 4);
    }
    return validateRgba({ width, height, data: rgba });
  } catch {
    return err('invalid', 'The image could not be read.');
  }
}

/** PNG via decodePng; JPEG and WebP via sharp when it can be loaded (`sharpPath`, SYNCLIFE_SHARP_PATH, 'sharp', SYNCLIFE_NPM_TOOLS). */
export function createNodeImageDecoder(options: { sharpPath?: string } = {}): ImageDecoder {
  type SharpPipeline = {
    rotate(): SharpPipeline;
    resize(o: { width: number; height: number; fit: 'inside' }): SharpPipeline;
    ensureAlpha(): SharpPipeline;
    raw(): SharpPipeline;
    toBuffer(o: { resolveWithObject: true }): Promise<{ data: Buffer; info: { width: number; height: number; channels: number } }>;
  };
  let sharp: ((input: Uint8Array, o?: unknown) => SharpPipeline) | null | undefined;
  const loadSharp = () => {
    if (sharp !== undefined) return sharp;
    const require = createRequire(import.meta.url);
    // Only explicit locations: an option, SYNCLIFE_SHARP_PATH, node_modules, or SYNCLIFE_NPM_TOOLS.
    const tools = process.env.SYNCLIFE_NPM_TOOLS;
    for (const id of [options.sharpPath, process.env.SYNCLIFE_SHARP_PATH, 'sharp', tools ? `${tools}/sharp` : undefined].filter((x): x is string => !!x)) {
      try {
        sharp = require(id);
        return sharp;
      } catch {
        /* try the next location */
      }
    }
    sharp = null;
    return sharp;
  };
  return {
    name: 'node',
    async decode(bytes, mimeType, options: DecodeOptions = {}) {
      if (mimeType === 'image/png') return decodePng(bytes, options.limits);
      const header = checkImageHeader(bytes, mimeType, options.limits);
      if (!header.ok) return header;
      const s = loadSharp();
      if (!s) return err('invalid', 'This image type needs sharp in Node (tests and benchmark only).');
      try {
        const target = decodeTarget(header.value.width, header.value.height, options.maxPixels ?? Number.MAX_SAFE_INTEGER);
        let pipeline = s(bytes, { limitInputPixels: options.limits?.maxInputPixels ?? 50_000_000 }).rotate();
        if (target.scaled) pipeline = pipeline.resize({ width: target.width, height: target.height, fit: 'inside' });
        const { data, info } = await pipeline.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        if (info.channels !== 4) return err('invalid', 'The image could not be read.');
        return ok({ width: info.width, height: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength) });
      } catch {
        return err('invalid', 'The image could not be read.');
      }
    },
  };
}
