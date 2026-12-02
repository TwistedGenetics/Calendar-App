// OCR boundary. The adapter only depends on this interface; engines are injected.
// Browser-safe: no Node imports here. Engines: src/engines (WebAssembly Tesseract,
// in a Web Worker or in-thread), src/node (Tesseract CLI, benchmark only) and the
// native recognisers implemented by Stream E against the contract below.
import { err, ok } from '@synclife/contracts';
import type { ErrorCode, OcrDocument, OcrEngine, OcrFailureReason, OcrImage, OcrRecognizeOptions, Result } from '@synclife/contracts';

// v0.3: the engine boundary lives in the contract (rota.ts); re-exported here for existing imports.
export type { OcrEngine, OcrFailureReason, OcrImage, OcrPixels, OcrRecognizeOptions } from '@synclife/contracts';

// What this package expects of every OcrEngine, on top of the contract's own rules:
//  - run on the device only: no network, no upload, no caching or logging of the image or text;
//  - return a contract `OcrDocument` whose `width`/`height` are the pixel size of the image it was
//    given (`pixels` when present, otherwise the decoded `bytes`, after EXIF orientation), with one
//    `OcrWord` per whitespace-separated word, `bbox` in those image pixels (top-left origin, y down,
//    x0 <= x1, y0 <= y1), `confidence` 0..1 from the platform (word level if available, otherwise its
//    line; 0.7 with `reportsConfidence: false` when the platform reports none), text NFC-normalised,
//    at most 200 characters per word and 20,000 words (more is an error);
//  - never throw: failures are errors whose `reason` is an `OcrFailureReason`;
//  - stop work and return reason 'cancelled' when `options.signal` is aborted.
// `preprocessed: true` means the image went through `preprocessRota` (levelled, flattened, table
// rules removed, letters about 32 px high): Tesseract engines then read it as one block (PSM 6).
// The adapter validates every result again (`validateOcrDocument`) and never trusts it.

/** Error code that goes with each OCR failure reason (image problems are `invalid`). */
export const OCR_ERROR_CODE: Readonly<Record<OcrFailureReason, ErrorCode>> = Object.freeze({
  engine_unavailable: 'unknown',
  engine_failed: 'unknown',
  timeout: 'unknown',
  cancelled: 'unknown',
  unreadable_image: 'invalid',
  image_too_large: 'invalid',
  image_too_small: 'invalid',
  unsupported_type: 'invalid',
});

/** A typed OCR failure (contract v0.3, ui-008): the UI reads `reason`, never the message. */
export const ocrError = (reason: OcrFailureReason, message: string): Result<never> => err(OCR_ERROR_CODE[reason], message, { reason });

/** Plain messages for each reason (used where an engine's own message is not shown). */
export const OCR_MESSAGES: Readonly<Record<OcrFailureReason, string>> = Object.freeze({
  engine_unavailable: 'Text recognition is not available on this device right now.',
  engine_failed: 'Text recognition failed.',
  timeout: 'Reading the rota took too long.',
  cancelled: 'Reading the rota was cancelled.',
  unreadable_image: 'The image could not be read.',
  image_too_large: 'The image is too large.',
  image_too_small: 'The image is too small to be a rota.',
  unsupported_type: 'This type of file cannot be read.',
});

/** The reason of an OCR error, or `fallback` when the error has none (or one outside the contract list). */
export function ocrReasonOf(e: { code: ErrorCode; reason?: string }, fallback: OcrFailureReason): OcrFailureReason {
  return e.reason && e.reason in OCR_ERROR_CODE ? (e.reason as OcrFailureReason) : fallback;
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

/** Lower-case MIME type without parameters; "image/jpg" is read as "image/jpeg". */
export const normaliseMimeType = (mimeType: string) => mimeType.split(';')[0]!.trim().toLowerCase().replace('image/jpg', 'image/jpeg');

/** True when `engine` decodes `mimeType` itself (contract v0.3 `acceptsMimeTypes`, e.g. HEIC for Apple Vision). */
export function engineDecodes(engine: OcrEngine | undefined, mimeType: string): boolean {
  const t = normaliseMimeType(mimeType);
  if (!engine || !Array.isArray(engine.acceptsMimeTypes) || (SUPPORTED_IMAGE_TYPES as readonly string[]).includes(t)) return false;
  return engine.acceptsMimeTypes.some((m) => typeof m === 'string' && normaliseMimeType(m) === t);
}

const ISO_BMFF_IMAGE_TYPES = ['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence', 'image/avif'];

/**
 * Checks for a type that only the engine decodes: not empty, at most 25 MB, not secretly one of the
 * types this package reads itself, and for HEIC/HEIF/AVIF an ISO-BMFF `ftyp` box. Its pixels are
 * never decoded here, so these images go to the engine as they are (no preprocessing).
 */
export function validateEngineDecodedImage(bytes: Uint8Array, mimeType: string): Result<string> {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return ocrError('unreadable_image', 'The image is empty.');
  if (bytes.length > MAX_IMAGE_BYTES) return ocrError('image_too_large', 'The image is larger than 25 MB.');
  const t = normaliseMimeType(mimeType);
  if (sniffImageType(bytes)) return ocrError('unsupported_type', 'The file type does not match its contents.');
  if (ISO_BMFF_IMAGE_TYPES.includes(t) && !startsWith(bytes, [0x66, 0x74, 0x79, 0x70], 4)) return ocrError('unsupported_type', 'The file type does not match its contents.');
  return ok(t);
}

export function validateImage(bytes: Uint8Array, mimeType: string): Result<(typeof SUPPORTED_IMAGE_TYPES)[number]> {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return ocrError('unreadable_image', 'The image is empty.');
  if (bytes.length > MAX_IMAGE_BYTES) return ocrError('image_too_large', 'The image is larger than 25 MB.');
  const sniffed = sniffImageType(bytes);
  if (!sniffed) return ocrError('unsupported_type', 'The file is not a supported image (PNG, JPEG, WebP or TIFF).');
  const declared = normaliseMimeType(mimeType);
  if (declared !== sniffed) return ocrError('unsupported_type', 'The file type does not match its contents.');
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

/**
 * Runs an engine at the trust boundary: it never throws, the result is validated, every failure
 * carries an `OcrFailureReason` (an engine error without one is `unreadable_image` when `invalid`,
 * otherwise `engine_failed`), and an aborted `signal` is `cancelled`. With `reportsConfidence: false`
 * the engine's confidences are placeholders, so every word is given confidence 1: OCR confidence
 * then never drives the low-confidence flag, while parsing evidence (OCR-confusable codes, repaired
 * digits, inferred values) still lowers field confidence as usual.
 */
export async function recogniseWith(engine: OcrEngine, image: OcrImage, options: OcrRecognizeOptions = {}): Promise<Result<OcrDocument>> {
  const aborted = () => options.signal?.aborted === true;
  if (aborted()) return ocrError('cancelled', OCR_MESSAGES.cancelled);
  let r: Result<OcrDocument>;
  try {
    r = await engine.recognize(image, options);
  } catch {
    return ocrError('engine_failed', OCR_MESSAGES.engine_failed);
  }
  if (aborted()) return ocrError('cancelled', OCR_MESSAGES.cancelled);
  if (!r || typeof r !== 'object') return ocrError('engine_failed', OCR_MESSAGES.engine_failed);
  if (!r.ok) {
    const reason = ocrReasonOf(r.error ?? { code: 'unknown' }, r.error?.code === 'invalid' ? 'unreadable_image' : 'engine_failed');
    return ocrError(reason, OCR_MESSAGES[reason]);
  }
  const doc = validateOcrDocument(r.value);
  if (!doc.ok) return err('unknown', 'Text recognition returned an unusable result.', { reason: 'engine_failed', ...(doc.error.issues ? { issues: doc.error.issues } : {}) });
  if (engine.reportsConfidence !== false) return doc;
  return ok({ ...doc.value, words: doc.value.words.map((w) => ({ ...w, confidence: 1 })) });
}
