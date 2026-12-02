// OCR boundary. The adapter only depends on this interface; engines are injected.
// Browser-safe: no Node imports here. Engines: src/engines (WebAssembly Tesseract,
// in a Web Worker or in-thread), src/node (Tesseract CLI, benchmark only) and the
// native recognisers implemented by Stream E against the contract below.
import { err, ok } from '@synclife/contracts';
import type { OcrDocument, Result } from '@synclife/contracts';

/** Decoded 8-bit pixels: 1 channel (grey) or 4 (RGBA), row-major, no padding. */
export interface OcrPixels {
  width: number;
  height: number;
  channels: 1 | 4;
  data: Uint8Array | Uint8ClampedArray;
}

export interface OcrImage {
  /** Encoded image (PNG, JPEG, WebP or TIFF). Always present (computed on first access for preprocessed images). */
  bytes: Uint8Array;
  mimeType: string;
  /** The same image as decoded pixels, when available. Engines that accept raw pixels should prefer these. */
  pixels?: OcrPixels;
}

export interface OcrRecognizeOptions {
  signal?: AbortSignal;
  /**
   * The image went through `preprocessRota`: levelled, flattened, table rules removed and
   * scaled so letters are about 32 px high. Tesseract engines then read it as one block (PSM 6).
   */
  preprocessed?: boolean;
}

/**
 * Text recogniser boundary. Implemented in this package by the WebAssembly Tesseract
 * engine (browser, PWA, Electron) and the Node Tesseract CLI engine (benchmark), and by
 * Stream E's native recognisers (Apple Vision on iOS, ML Kit on Android).
 *
 * Every implementation must:
 *  - run on the device only: no network, no upload, no caching or logging of the image or text;
 *  - return a contract `OcrDocument` whose `width`/`height` are the pixel size of the image it was
 *    given (`pixels` when present, otherwise the decoded `bytes`, after EXIF orientation), with one
 *    `OcrWord` per whitespace-separated word, `bbox` in those image pixels (top-left origin, y down,
 *    x0 <= x1, y0 <= y1), `confidence` 0..1 from the platform (word level if available, otherwise its
 *    line; 0.7 when the platform reports none), text NFC-normalised, at most 200 characters per word
 *    and 20,000 words (more is an error);
 *  - return `invalid` for images it cannot read and `unknown` for engine failures, never throw;
 *  - stop work and return an error when `options.signal` is aborted.
 * The adapter validates the result again (`validateOcrDocument`) and never trusts it.
 */
export interface OcrEngine {
  /** Short identifier for reports, e.g. "tesseract-wasm 7.0.0 (eng)". Never includes document content. */
  readonly name: string;
  /** True when the engine reads `pixels` directly (the adapter then skips encoding a PNG for it). */
  readonly acceptsPixels?: boolean;
  recognize(image: OcrImage, options?: OcrRecognizeOptions): Promise<Result<OcrDocument>>;
  /** Releases workers or native resources. */
  dispose?(): Promise<void>;
}

export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
export const MAX_OCR_WORDS = 20_000;
export const MAX_WORD_LENGTH = 200;
const MAX_DIMENSION = 50_000;

export const SUPPORTED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/tiff'] as const;

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  return signature.every((b, i) => bytes[offset + i] === b);
}

/** Detects the real image type from magic bytes (the declared MIME type is not trusted). */
export function sniffImageType(bytes: Uint8Array): (typeof SUPPORTED_IMAGE_TYPES)[number] | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  if (startsWith(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWith(bytes, [0x4d, 0x4d, 0x00, 0x2a])) return 'image/tiff';
  return null;
}

export function isPdf(bytes: Uint8Array): boolean {
  // "%PDF-" may be preceded by up to 1 KB of junk according to common reader behaviour.
  const limit = Math.min(bytes.length - 5, 1024);
  for (let i = 0; i <= limit; i++) {
    if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d], i)) return true;
  }
  return false;
}

export function validateImage(bytes: Uint8Array, mimeType: string): Result<(typeof SUPPORTED_IMAGE_TYPES)[number]> {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return err('invalid', 'The image is empty.');
  if (bytes.length > MAX_IMAGE_BYTES) return err('invalid', 'The image is larger than 25 MB.');
  const sniffed = sniffImageType(bytes);
  if (!sniffed) return err('invalid', 'The file is not a supported image (PNG, JPEG, WebP or TIFF).');
  const declared = mimeType.toLowerCase().replace('image/jpg', 'image/jpeg');
  if (declared !== sniffed) return err('invalid', 'The file type does not match its contents.');
  return ok(sniffed);
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/**
 * Structural validation of an OcrDocument from any source (engine output and
 * caller-supplied documents are both trust boundaries). Confidences outside 0..1
 * are rejected rather than clamped so engine bugs surface.
 */
export function validateOcrDocument(doc: unknown): Result<OcrDocument> {
  const issues: { path: string; message: string }[] = [];
  if (typeof doc !== 'object' || doc === null) return err('invalid', 'OCR result is malformed.', { issues: [{ path: '', message: 'Expected an object' }] });
  const d = doc as Record<string, unknown>;
  if (!finite(d.width) || d.width <= 0 || d.width > MAX_DIMENSION) issues.push({ path: 'width', message: 'Expected a positive number' });
  if (!finite(d.height) || d.height <= 0 || d.height > MAX_DIMENSION) issues.push({ path: 'height', message: 'Expected a positive number' });
  if (!Array.isArray(d.words)) {
    issues.push({ path: 'words', message: 'Expected an array' });
  } else if (d.words.length > MAX_OCR_WORDS) {
    issues.push({ path: 'words', message: `More than ${MAX_OCR_WORDS} words` });
  } else {
    d.words.forEach((w: unknown, i: number) => {
      if (issues.length >= 20) return;
      const word = w as Record<string, unknown> | null;
      if (typeof word !== 'object' || word === null) {
        issues.push({ path: `words.${i}`, message: 'Expected an object' });
        return;
      }
      if (typeof word.text !== 'string' || word.text.length > MAX_WORD_LENGTH) issues.push({ path: `words.${i}.text`, message: `Expected a string of at most ${MAX_WORD_LENGTH} characters` });
      if (!finite(word.confidence) || word.confidence < 0 || word.confidence > 1) issues.push({ path: `words.${i}.confidence`, message: 'Expected a number from 0 to 1' });
      const b = word.bbox as Record<string, unknown> | null;
      if (typeof b !== 'object' || b === null || ![b.x0, b.y0, b.x1, b.y1].every(finite) || (b.x1 as number) < (b.x0 as number) || (b.y1 as number) < (b.y0 as number)) {
        issues.push({ path: `words.${i}.bbox`, message: 'Expected finite x0 <= x1 and y0 <= y1' });
      }
      const extra = Object.keys(word).filter((k) => !['text', 'confidence', 'bbox'].includes(k));
      if (extra.length) issues.push({ path: `words.${i}`, message: 'Unexpected fields' });
    });
  }
  if (issues.length) return err('invalid', 'OCR result is malformed.', { issues });
  const words = (d.words as OcrDocument['words']).map((w) => ({ text: w.text, confidence: w.confidence, bbox: { x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 } }));
  return ok({ width: d.width as number, height: d.height as number, words });
}
