// Visual regression helpers for the approved design baseline (docs/design/approved).
// Dependency-free: PNG decode/encode with node:zlib, pixel comparison in plain JS.
//
// Thresholds (documented in docs/ui/VISUAL-REGRESSION.md):
//   * A pixel DIFFERS when any of its R, G, B or A channels differs by more than
//     CHANNEL_THRESHOLD (24 of 255, about 9%). This absorbs anti-aliasing and
//     sub-pixel text rasterisation noise; any real change of colour is far larger
//     (the closest pair of theme colours, panel vs raised panel, differs by 9+).
//   * A screen PASSES when the differing pixels are at most MAX_DIFF_RATIO of the
//     image (0.02%: 259 pixels at desktop 1440 x 900, 263 at mobile 780 x 1688,
//     157 at tablet 1024 x 768) AND the image sizes are identical. A changed word
//     of 14 px text differs by several hundred pixels, so wording changes fail.
import { deflateSync, inflateSync, crc32 } from 'node:zlib';

export const CHANNEL_THRESHOLD = 24;
export const MAX_DIFF_RATIO = 0.0002;

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** Decodes an 8-bit, non-interlaced greyscale, RGB, grey+alpha or RGBA PNG into RGBA pixels. */
export function decodePng(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG');
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette = null;
  let trns = null;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  if (bitDepth !== 8 || interlace !== 0) throw new Error(`unsupported PNG (bit depth ${bitDepth}, interlace ${interlace})`);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`unsupported PNG colour type ${colorType}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let v = line[x];
      switch (filter) {
        case 0:
          break;
        case 1:
          v += a;
          break;
        case 2:
          v += b;
          break;
        case 3:
          v += (a + b) >> 1;
          break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          break;
        }
        default:
          throw new Error(`bad PNG filter ${filter}`);
      }
      out[x] = v & 255;
    }
    prev = out;
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i++, j += channels) {
    let r, g, b, a;
    if (colorType === 6) [r, g, b, a] = [pixels[j], pixels[j + 1], pixels[j + 2], pixels[j + 3]];
    else if (colorType === 2) [r, g, b, a] = [pixels[j], pixels[j + 1], pixels[j + 2], 255];
    else if (colorType === 0) [r, g, b, a] = [pixels[j], pixels[j], pixels[j], 255];
    else if (colorType === 4) [r, g, b, a] = [pixels[j], pixels[j], pixels[j], pixels[j + 1]];
    else {
      const k = pixels[j];
      [r, g, b] = [palette[k * 3], palette[k * 3 + 1], palette[k * 3 + 2]];
      a = trns && k < trns.length ? trns[k] : 255;
    }
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = a;
  }
  return { width, height, data: rgba };
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}

/** Encodes RGBA pixels as an 8-bit RGBA PNG. */
export function encodePng({ width, height, data }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    Buffer.from(data.buffer, data.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  }
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * Compares two PNGs. Returns counts and, when anything differs, a diff image:
 * the expected image dimmed to 25% grey, differing pixels in solid magenta.
 */
export function comparePng(actualBuf, expectedBuf, { channelThreshold = CHANNEL_THRESHOLD, maxDiffRatio = MAX_DIFF_RATIO } = {}) {
  const actual = decodePng(actualBuf);
  const expected = decodePng(expectedBuf);
  const total = expected.width * expected.height;
  if (actual.width !== expected.width || actual.height !== expected.height) {
    return {
      pass: false,
      sizeMismatch: true,
      actualSize: `${actual.width}x${actual.height}`,
      expectedSize: `${expected.width}x${expected.height}`,
      diffPixels: total,
      ratio: 1,
      maxDelta: 255,
      diffImage: null,
    };
  }
  const a = actual.data;
  const e = expected.data;
  const diff = new Uint8Array(a.length);
  let diffPixels = 0;
  let maxDelta = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.max(Math.abs(a[i] - e[i]), Math.abs(a[i + 1] - e[i + 1]), Math.abs(a[i + 2] - e[i + 2]), Math.abs(a[i + 3] - e[i + 3]));
    if (d > maxDelta) maxDelta = d;
    if (d > channelThreshold) {
      diffPixels++;
      diff[i] = 255;
      diff[i + 1] = 0;
      diff[i + 2] = 255;
      diff[i + 3] = 255;
    } else {
      const grey = Math.round((e[i] * 0.299 + e[i + 1] * 0.587 + e[i + 2] * 0.114) * 0.25 + 191);
      diff[i] = diff[i + 1] = diff[i + 2] = grey;
      diff[i + 3] = 255;
    }
  }
  const ratio = diffPixels / total;
  return {
    pass: ratio <= maxDiffRatio,
    sizeMismatch: false,
    diffPixels,
    ratio,
    maxDelta,
    allowedPixels: Math.floor(total * maxDiffRatio),
    diffImage: diffPixels > 0 ? encodePng({ width: expected.width, height: expected.height, data: diff }) : null,
  };
}
