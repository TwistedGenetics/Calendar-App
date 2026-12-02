// Image type sniffing and pixel dimensions from file headers (no decoding), so
// OCR boxes can be checked against the image they came from. JPEG dimensions
// follow the EXIF orientation (an image stored sideways but displayed upright
// reports its upright size), matching how Vision and ML Kit report coordinates.

export type OcrImageType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/heic' | 'image/tiff';

export interface ImageSize {
  width: number;
  height: number;
}

const ascii = (bytes: Uint8Array, start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length));

export function sniffOcrImageType(bytes: Uint8Array): OcrImageType | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0x89 && ascii(bytes, 1, 3) === 'PNG') return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'image/webp';
  if (ascii(bytes, 4, 4) === 'ftyp' && /^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(ascii(bytes, 8, 4))) return 'image/heic';
  if ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0) || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0 && bytes[3] === 0x2a)) return 'image/tiff';
  return null;
}

/** Declared MIME type, normalised ("image/jpg" -> "image/jpeg"). */
export function normaliseImageMime(mimeType: string): string {
  const m = mimeType.trim().toLowerCase();
  return m === 'image/jpg' || m === 'image/pjpeg' ? 'image/jpeg' : m === 'image/heif' ? 'image/heic' : m;
}

function u16(b: Uint8Array, i: number, little: boolean): number {
  return little ? (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8) : ((b[i] ?? 0) << 8) | (b[i + 1] ?? 0);
}
function u32(b: Uint8Array, i: number, little: boolean): number {
  return little ? (u16(b, i, true) | (u16(b, i + 2, true) << 16)) >>> 0 : ((u16(b, i, false) << 16) | u16(b, i + 2, false)) >>> 0;
}

/** EXIF orientation (1..8) from a JPEG APP1 segment body starting at "Exif\0\0"; 1 when absent. */
function exifOrientation(b: Uint8Array, start: number, end: number): number {
  if (ascii(b, start, 6) !== 'Exif\0\0') return 1;
  const tiff = start + 6;
  const order = ascii(b, tiff, 2);
  if (order !== 'II' && order !== 'MM') return 1;
  const little = order === 'II';
  const ifd = tiff + u32(b, tiff + 4, little);
  if (ifd + 2 > end) return 1;
  const count = u16(b, ifd, little);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) break;
    if (u16(b, entry, little) === 0x0112) {
      const value = u16(b, entry + 8, little);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

function jpegSize(b: Uint8Array): ImageSize | null {
  let i = 2;
  let orientation = 1;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1] ?? 0;
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null; // end of image or scan data before any frame header
    const length = u16(b, i + 2, false);
    if (length < 2 || i + 2 + length > b.length) return null;
    const body = i + 4;
    if (marker === 0xe1) orientation = exifOrientation(b, body, i + 2 + length);
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      const height = u16(b, body + 1, false);
      const width = u16(b, body + 3, false);
      if (!width || !height) return null;
      return orientation >= 5 ? { width: height, height: width } : { width, height };
    }
    i += 2 + length;
  }
  return null;
}

function webpSize(b: Uint8Array): ImageSize | null {
  const chunk = ascii(b, 12, 4);
  if (chunk === 'VP8 ' && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
    return { width: u16(b, 26, true) & 0x3fff, height: u16(b, 28, true) & 0x3fff };
  }
  if (chunk === 'VP8L' && b.length >= 25 && b[20] === 0x2f) {
    const bits = u32(b, 21, true);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X' && b.length >= 30) {
    const w = (b[24] ?? 0) | ((b[25] ?? 0) << 8) | ((b[26] ?? 0) << 16);
    const h = (b[27] ?? 0) | ((b[28] ?? 0) << 8) | ((b[29] ?? 0) << 16);
    return { width: w + 1, height: h + 1 };
  }
  return null;
}

/** Upright pixel size for PNG, JPEG (EXIF-aware) and WebP; null for other or malformed files. */
export function readImageSize(bytes: Uint8Array): ImageSize | null {
  const type = sniffOcrImageType(bytes);
  let size: ImageSize | null = null;
  if (type === 'image/png' && bytes.length >= 24 && ascii(bytes, 12, 4) === 'IHDR') size = { width: u32(bytes, 16, false), height: u32(bytes, 20, false) };
  else if (type === 'image/jpeg') size = jpegSize(bytes);
  else if (type === 'image/webp') size = webpSize(bytes);
  if (!size || size.width <= 0 || size.height <= 0 || size.width > 50_000 || size.height > 50_000) return null;
  return size;
}
