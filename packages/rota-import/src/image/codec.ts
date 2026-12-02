// Minimal image codecs for the OCR boundary, pure TypeScript:
//  - `imageDimensions` reads width/height from PNG, JPEG, WebP and TIFF headers so oversized
//    images (decompression bombs) are refused before anything is decoded;
//  - `encodePng` writes an 8-bit greyscale or RGBA PNG (zlib with fixed-Huffman LZ77),
//    used to hand preprocessed pixels to engines that only accept encoded images.
import type { GrayImage, RgbaImage } from './raster';

const be32 = (b: Uint8Array, o: number) => ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0;
const be16 = (b: Uint8Array, o: number) => (b[o]! << 8) | b[o + 1]!;
const le16 = (b: Uint8Array, o: number) => b[o]! | (b[o + 1]! << 8);
const le24 = (b: Uint8Array, o: number) => b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16);

/** Width and height from the file header, or null when the header is missing or unreadable. */
export function imageDimensions(bytes: Uint8Array, mimeType: string): { width: number; height: number } | null {
  try {
    if (mimeType === 'image/png') {
      if (bytes.length < 24 || be32(bytes, 12) !== 0x49484452) return null; // IHDR
      return { width: be32(bytes, 16), height: be32(bytes, 20) };
    }
    if (mimeType === 'image/jpeg') {
      let i = 2;
      while (i + 9 < bytes.length) {
        if (bytes[i] !== 0xff) {
          i++;
          continue;
        }
        const marker = bytes[i + 1]!;
        if (marker === 0xff) {
          i++;
          continue;
        }
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          i += 2;
          continue;
        }
        const len = be16(bytes, i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { height: be16(bytes, i + 5), width: be16(bytes, i + 7) };
        }
        if (marker === 0xda || len < 2) return null;
        i += 2 + len;
      }
      return null;
    }
    if (mimeType === 'image/tiff') {
      // First IFD: ImageWidth (256) and ImageLength (257), SHORT or LONG.
      if (bytes.length < 8) return null;
      const le = bytes[0] === 0x49;
      const u16 = (o: number) => (le ? bytes[o]! | (bytes[o + 1]! << 8) : (bytes[o]! << 8) | bytes[o + 1]!);
      const u32 = (o: number) => (le ? (bytes[o]! | (bytes[o + 1]! << 8) | (bytes[o + 2]! << 16) | (bytes[o + 3]! << 24)) >>> 0 : be32(bytes, o));
      const ifd = u32(4);
      if (ifd + 2 > bytes.length) return null;
      const count = u16(ifd);
      let width = 0;
      let height = 0;
      for (let i = 0; i < count && i < 512; i++) {
        const e = ifd + 2 + i * 12;
        if (e + 12 > bytes.length) return null;
        const tag = u16(e);
        const type = u16(e + 2);
        const value = type === 3 ? u16(e + 8) : type === 4 ? u32(e + 8) : 0;
        if (tag === 256) width = value;
        if (tag === 257) height = value;
      }
      return width && height ? { width, height } : null;
    }
    if (mimeType === 'image/webp') {
      if (bytes.length < 30) return null;
      const fourcc = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
      if (fourcc === 'VP8 ') return { width: le16(bytes, 26) & 0x3fff, height: le16(bytes, 28) & 0x3fff };
      if (fourcc === 'VP8L') {
        const b = bytes;
        const width = 1 + (((b[22]! & 0x3f) << 8) | b[21]!);
        const height = 1 + (((b[24]! & 0x0f) << 10) | (b[23]! << 2) | ((b[22]! & 0xc0) >> 6));
        return { width, height };
      }
      if (fourcc === 'VP8X') return { width: 1 + le24(bytes, 24), height: 1 + le24(bytes, 27) };
      return null;
    }
  } catch {
    return null;
  }
  return null;
}

// ---------- PNG encoder

let crcTable: Uint32Array | null = null;
function crc32(data: Uint8Array, start = 0, end = data.length, crc = 0xffffffff): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  for (let i = start; i < end; i++) crc = crcTable[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  return crc;
}

class BitWriter {
  buf: Uint8Array;
  len = 0;
  private bits = 0;
  private count = 0;
  constructor(capacity: number) {
    this.buf = new Uint8Array(Math.max(1024, capacity));
  }
  private byte(b: number) {
    if (this.len >= this.buf.length) {
      const next = new Uint8Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf[this.len++] = b;
  }
  /** Writes `n` bits of `value`, least significant first. */
  write(value: number, n: number) {
    this.bits |= value << this.count;
    this.count += n;
    while (this.count >= 8) {
      this.byte(this.bits & 0xff);
      this.bits >>>= 8;
      this.count -= 8;
    }
  }
  /** Writes a Huffman code (most significant bit first). */
  code(code: number, n: number) {
    let rev = 0;
    for (let i = 0; i < n; i++) rev |= ((code >> i) & 1) << (n - 1 - i);
    this.write(rev, n);
  }
  flush() {
    if (this.count > 0) this.byte(this.bits & 0xff);
    this.bits = 0;
    this.count = 0;
  }
  bytes(): Uint8Array {
    return this.buf.subarray(0, this.len);
  }
}

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

function writeLiteral(w: BitWriter, lit: number) {
  if (lit < 144) w.code(0x30 + lit, 8);
  else if (lit < 256) w.code(0x190 + lit - 144, 9);
  else if (lit < 280) w.code(lit - 256, 7);
  else w.code(0xc0 + lit - 280, 8);
}

function writeMatch(w: BitWriter, length: number, dist: number) {
  let li = LEN_BASE.length - 1;
  while (LEN_BASE[li]! > length) li--;
  writeLiteral(w, 257 + li);
  if (LEN_EXTRA[li]) w.write(length - LEN_BASE[li]!, LEN_EXTRA[li]!);
  let di = DIST_BASE.length - 1;
  while (DIST_BASE[di]! > dist) di--;
  w.code(di, 5);
  if (DIST_EXTRA[di]) w.write(dist - DIST_BASE[di]!, DIST_EXTRA[di]!);
}

/** zlib stream (RFC 1950) with one fixed-Huffman deflate block and greedy LZ77 matching. */
export function zlibCompress(data: Uint8Array): Uint8Array {
  const w = new BitWriter(data.length / 4 + 64);
  w.write(0x78, 8);
  w.write(0x01, 8);
  w.write(1, 1); // BFINAL
  w.write(1, 2); // fixed Huffman
  const head = new Int32Array(1 << 16).fill(-1);
  const prev = new Int32Array(Math.min(data.length, 1 << 15)).fill(-1);
  const hash = (i: number) => ((data[i]! << 8) ^ (data[i + 1]! << 4) ^ data[i + 2]!) & 0xffff;
  const insert = (i: number) => {
    if (i + 2 >= data.length) return;
    const h = hash(i);
    prev[i & 0x7fff] = head[h]!;
    head[h] = i;
  };
  let i = 0;
  while (i < data.length) {
    let bestLen = 0;
    let bestDist = 0;
    if (i + 2 < data.length) {
      let cand = head[hash(i)]!;
      let chain = 8;
      while (cand >= 0 && i - cand <= 32768 && chain-- > 0) {
        let l = 0;
        const max = Math.min(258, data.length - i);
        while (l < max && data[cand + l] === data[i + l]) l++;
        if (l > bestLen) {
          bestLen = l;
          bestDist = i - cand;
          if (l === max) break;
        }
        const next = prev[cand & 0x7fff]!;
        if (next >= cand) break;
        cand = next;
      }
    }
    if (bestLen >= 3) {
      writeMatch(w, bestLen, bestDist);
      for (let k = 0; k < bestLen; k++) insert(i + k);
      i += bestLen;
    } else {
      writeLiteral(w, data[i]!);
      insert(i);
      i++;
    }
  }
  writeLiteral(w, 256);
  w.flush();
  let a = 1;
  let b = 0;
  for (let k = 0; k < data.length; k++) {
    a = (a + data[k]!) % 65521;
    b = (b + a) % 65521;
  }
  const adler = ((b << 16) | a) >>> 0;
  w.write((adler >>> 24) & 0xff, 8);
  w.write((adler >>> 16) & 0xff, 8);
  w.write((adler >>> 8) & 0xff, 8);
  w.write(adler & 0xff, 8);
  return w.bytes().slice();
}

/** Encodes an 8-bit greyscale (1 byte per pixel) or RGBA (4 bytes per pixel) image as PNG. */
export function encodePng(img: GrayImage | RgbaImage): Uint8Array {
  const channels = img.data.length === img.width * img.height ? 1 : 4;
  const rowLen = img.width * channels;
  const raw = new Uint8Array((rowLen + 1) * img.height);
  for (let y = 0; y < img.height; y++) {
    raw[y * (rowLen + 1)] = 0;
    raw.set(img.data.subarray(y * rowLen, (y + 1) * rowLen), y * (rowLen + 1) + 1);
  }
  const idat = zlibCompress(raw);
  const chunks: [string, Uint8Array][] = [
    ['IHDR', new Uint8Array([...u32(img.width), ...u32(img.height), 8, channels === 1 ? 0 : 6, 0, 0, 0])],
    ['IDAT', idat],
    ['IEND', new Uint8Array(0)],
  ];
  const total = 8 + chunks.reduce((n, [, d]) => n + 12 + d.length, 0);
  const out = new Uint8Array(total);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let o = 8;
  for (const [type, data] of chunks) {
    out.set(u32(data.length), o);
    const typeBytes = new Uint8Array([...type].map((c) => c.charCodeAt(0)));
    out.set(typeBytes, o + 4);
    out.set(data, o + 8);
    const crc = (crc32(data, 0, data.length, crc32(typeBytes)) ^ 0xffffffff) >>> 0;
    out.set(u32(crc), o + 8 + data.length);
    o += 12 + data.length;
  }
  return out;
}

const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
