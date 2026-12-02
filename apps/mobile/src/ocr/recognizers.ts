// On-device text recognition engines for rota photos: Apple Vision on iOS and
// Google ML Kit (bundled Latin model) on Android, reached through injected
// Capacitor plugin interfaces (./types.ts). Everything runs on the device; the
// image is written to a private cache file for the native call and always deleted.
// Results are mapped to the contract OcrDocument: pixel boxes (origin top-left,
// upright image), confidence 0..1, at most MAX_OCR_WORDS words of at most
// MAX_WORD_LENGTH characters. Errors never contain document text.
import { err, ok, type OcrDocument, type OcrFailureReason, type OcrWord, type Result } from '@synclife/contracts';
import { normaliseImageMime, readImageSize, sniffOcrImageType, type ImageSize, type OcrImageType } from './image-info';
import type {
  MlKitRect,
  MlKitTextRecognitionPlugin,
  NativeOcrEngine,
  OcrImage,
  OcrRecognizeOptions,
  OcrScratchFiles,
  VisionNormalizedRect,
  VisionTextRecognitionPlugin,
  VisionTextResult,
} from './types';

/** Same limits as the rota importer's OCR validation. */
export const MAX_OCR_IMAGE_BYTES = 25 * 1024 * 1024;
export const MAX_OCR_WORDS = 20_000;
export const MAX_WORD_LENGTH = 200;
const MAX_DIMENSION = 50_000;
/**
 * Used when ML Kit does not report a confidence. Contract v0.3 (OcrEngine): 0.7 with
 * `reportsConfidence: false`, so the placeholder never drives the low-confidence flag.
 */
export const DEFAULT_UNREPORTED_CONFIDENCE = 0.7;

const EXTENSIONS: Record<OcrImageType, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/heic': 'heic', 'image/tiff': 'tiff' };

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round2 = (n: number) => Math.round(n * 100) / 100;

function validSize(width: unknown, height: unknown): ImageSize | null {
  return finite(width) && finite(height) && width > 0 && height > 0 && width <= MAX_DIMENSION && height <= MAX_DIMENSION ? { width, height } : null;
}

/** Trimmed, control characters removed; null when empty or implausibly long. */
export function cleanWordText(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const t = text.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return t.length === 0 || t.length > MAX_WORD_LENGTH ? null : t;
}

function confidence(value: unknown, fallback: number): number {
  return finite(value) ? clamp(value, 0, 1) : fallback;
}

function pixelBox(x0: number, y0: number, x1: number, y1: number, size: ImageSize): OcrWord['bbox'] | null {
  if (![x0, y0, x1, y1].every(finite)) return null;
  const a = { x0: clamp(Math.min(x0, x1), 0, size.width), y0: clamp(Math.min(y0, y1), 0, size.height), x1: clamp(Math.max(x0, x1), 0, size.width), y1: clamp(Math.max(y0, y1), 0, size.height) };
  return { x0: round2(a.x0), y0: round2(a.y0), x1: round2(a.x1), y1: round2(a.y1) };
}

/** Vision's normalised, bottom-left-origin rectangle to pixels with a top-left origin. */
export function visionRectToPixels(r: VisionNormalizedRect, size: ImageSize): OcrWord['bbox'] | null {
  if (!r || ![r.x, r.y, r.width, r.height].every(finite)) return null;
  return pixelBox(r.x * size.width, (1 - (r.y + r.height)) * size.height, (r.x + r.width) * size.width, (1 - r.y) * size.height, size);
}

/** Splits a line into whitespace-separated words with boxes proportional to character position. */
export function splitLineProportionally(text: string, box: OcrWord['bbox']): { text: string; bbox: OcrWord['bbox'] }[] {
  const out: { text: string; bbox: OcrWord['bbox'] }[] = [];
  const total = text.length;
  if (total === 0) return out;
  const width = box.x1 - box.x0;
  for (const m of text.matchAll(/\S+/g)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    out.push({ text: m[0], bbox: { x0: round2(box.x0 + (width * start) / total), y0: box.y0, x1: round2(box.x0 + (width * end) / total), y1: box.y1 } });
  }
  return out;
}

/** Maps the Vision plugin result to an OcrDocument (one confidence per line, applied to its words). */
export function mapVisionResult(result: VisionTextResult): OcrDocument {
  const size = validSize(result?.width, result?.height);
  if (!size) throw new Error('invalid size');
  const words: OcrWord[] = [];
  for (const obs of Array.isArray(result.observations) ? result.observations : []) {
    if (words.length >= MAX_OCR_WORDS) break;
    const conf = confidence(obs?.confidence, 0);
    const lineBox = visionRectToPixels(obs?.box, size);
    const pieces =
      Array.isArray(obs?.words) && obs.words.length > 0
        ? obs.words.map((w) => ({ text: w?.text, bbox: visionRectToPixels(w?.box, size) }))
        : lineBox && typeof obs?.text === 'string'
          ? splitLineProportionally(obs.text, lineBox)
          : [];
    for (const piece of pieces) {
      const text = cleanWordText(piece.text);
      if (!text || !piece.bbox || words.length >= MAX_OCR_WORDS) continue;
      words.push({ text, confidence: conf, bbox: piece.bbox });
    }
  }
  return { width: size.width, height: size.height, words };
}

function rectOk(r: MlKitRect | undefined): r is MlKitRect {
  return !!r && [r.left, r.top, r.right, r.bottom].every(finite);
}

/**
 * Maps ML Kit blocks/lines/elements (pixel boxes) to an OcrDocument. If every box
 * only fits the image with width and height swapped (a plugin that ignored the
 * EXIF orientation), the swapped size is used.
 */
export function mapMlKitResult(result: { blocks: unknown }, imageSize: ImageSize, unreportedConfidence = DEFAULT_UNREPORTED_CONFIDENCE): OcrDocument {
  const base = validSize(imageSize?.width, imageSize?.height);
  if (!base) throw new Error('invalid size');
  const raw: { text: unknown; rect: MlKitRect; conf: number }[] = [];
  const blocks = Array.isArray(result?.blocks) ? (result.blocks as { lines?: unknown }[]) : [];
  for (const block of blocks) {
    for (const line of Array.isArray(block?.lines) ? (block.lines as { confidence?: unknown; elements?: unknown }[]) : []) {
      const lineConf = confidence(line?.confidence, unreportedConfidence);
      for (const el of Array.isArray(line?.elements) ? (line.elements as { text?: unknown; boundingBox?: MlKitRect; confidence?: unknown }[]) : []) {
        if (rectOk(el?.boundingBox)) raw.push({ text: el.text, rect: el.boundingBox, conf: confidence(el.confidence, lineConf) });
      }
    }
  }
  const maxX = Math.max(0, ...raw.map((r) => Math.max(r.rect.left, r.rect.right)));
  const maxY = Math.max(0, ...raw.map((r) => Math.max(r.rect.top, r.rect.bottom)));
  const fits = (s: ImageSize) => maxX <= s.width + 2 && maxY <= s.height + 2;
  const swapped = { width: base.height, height: base.width };
  const size = !fits(base) && fits(swapped) ? swapped : base;
  const words: OcrWord[] = [];
  for (const r of raw) {
    if (words.length >= MAX_OCR_WORDS) break;
    const text = cleanWordText(r.text);
    const bbox = pixelBox(r.rect.left, r.rect.top, r.rect.right, r.rect.bottom, size);
    if (text && bbox) words.push({ text, confidence: r.conf, bbox });
  }
  return { width: size.width, height: size.height, words };
}

interface EngineCore {
  name: string;
  reportsConfidence: boolean;
  accepts: readonly OcrImageType[];
  scratch: OcrScratchFiles;
  run(fileUrl: string, bytes: Uint8Array, type: OcrImageType): Promise<OcrDocument>;
}

/** Contract v0.3 failure: `reason` is an OcrFailureReason; the message never contains image content. */
const failure = (code: 'invalid' | 'unknown', reason: OcrFailureReason, message: string) => err(code, message, { reason });
const CANCELLED = 'Text recognition was cancelled.';

function createEngine(core: EngineCore): NativeOcrEngine {
  // Types the rota pipeline does not decode itself but this engine does (contract acceptsMimeTypes).
  const extra = core.accepts.filter((t) => t === 'image/heic' || t === 'image/tiff');
  return {
    name: core.name,
    reportsConfidence: core.reportsConfidence,
    ...(extra.length ? { acceptsMimeTypes: Object.freeze([...extra]) } : {}),
    async recognize(image: OcrImage, options: OcrRecognizeOptions = {}): Promise<Result<OcrDocument>> {
      if (options.signal?.aborted) return failure('unknown', 'cancelled', CANCELLED);
      const bytes = image?.bytes;
      if (!(bytes instanceof Uint8Array) || bytes.length === 0) return failure('invalid', 'unreadable_image', 'The image is empty.');
      if (bytes.length > MAX_OCR_IMAGE_BYTES) return failure('invalid', 'image_too_large', 'The image is larger than 25 MB.');
      const type = sniffOcrImageType(bytes);
      if (!type || !core.accepts.includes(type)) return failure('invalid', 'unsupported_type', `On this device, text can be read from ${core.accepts.map((t) => t.slice(6).toUpperCase()).join(', ')} images.`);
      if (typeof image.mimeType !== 'string' || normaliseImageMime(image.mimeType) !== type) return failure('invalid', 'unsupported_type', 'The file type does not match its contents.');
      let fileUrl: string;
      try {
        fileUrl = await core.scratch.write(bytes, EXTENSIONS[type]);
      } catch {
        return failure('unknown', 'engine_failed', 'Could not prepare the image for text recognition.');
      }
      let document: OcrDocument;
      try {
        document = await core.run(fileUrl, bytes, type);
      } catch {
        return failure('unknown', 'engine_failed', 'Text recognition failed on this device.');
      } finally {
        // The copy of the rota photo never outlives the call.
        await core.scratch.remove(fileUrl).catch(() => undefined);
      }
      if (options.signal?.aborted) return failure('unknown', 'cancelled', CANCELLED);
      return ok(document);
    },
  };
}

export interface VisionEngineOptions {
  plugin: VisionTextRecognitionPlugin;
  scratch: OcrScratchFiles;
  /** BCP 47 languages in priority order (default British English). */
  languages?: string[];
  level?: 'accurate' | 'fast';
}

/** iOS: Apple Vision VNRecognizeTextRequest. Language correction is off so shift codes (E, L, N, OFF) and times are read literally. */
export function createVisionOcrEngine(options: VisionEngineOptions): NativeOcrEngine {
  const languages = options.languages ?? ['en-GB'];
  const level = options.level ?? 'accurate';
  return createEngine({
    name: `apple-vision (${level})`,
    reportsConfidence: true,
    accepts: ['image/jpeg', 'image/png', 'image/heic', 'image/webp', 'image/tiff'],
    scratch: options.scratch,
    run: async (fileUrl) => mapVisionResult(await options.plugin.recognizeText({ path: fileUrl, languages, level, usesLanguageCorrection: false })),
  });
}

export interface MlKitEngineOptions {
  plugin: MlKitTextRecognitionPlugin;
  scratch: OcrScratchFiles;
  /** Confidence used when the plugin reports none (see DEFAULT_UNREPORTED_CONFIDENCE). */
  unreportedConfidence?: number;
}

/** Android: Google ML Kit Text Recognition v2, bundled Latin model (no download, no image upload). */
export function createMlKitOcrEngine(options: MlKitEngineOptions): NativeOcrEngine {
  const fallback = clamp(options.unreportedConfidence ?? DEFAULT_UNREPORTED_CONFIDENCE, 0, 1);
  return createEngine({
    name: 'google-mlkit-text-v2 (latin)',
    reportsConfidence: false,
    accepts: ['image/jpeg', 'image/png', 'image/webp'],
    scratch: options.scratch,
    run: async (fileUrl, bytes) => {
      const size = readImageSize(bytes);
      if (!size) throw new Error('unreadable image header');
      return mapMlKitResult(await options.plugin.processImage({ path: fileUrl }), size, fallback);
    },
  });
}

export interface NativeOcrModules {
  /** Capacitor.getPlatform() */
  platform: string;
  scratch: OcrScratchFiles;
  vision?: VisionTextRecognitionPlugin;
  mlkit?: MlKitTextRecognitionPlugin;
}

/** The on-device engine for this platform, or undefined (web, or plugin not installed). */
export function createNativeOcrEngine(modules: NativeOcrModules): NativeOcrEngine | undefined {
  if (modules.platform === 'ios' && modules.vision) return createVisionOcrEngine({ plugin: modules.vision, scratch: modules.scratch });
  if (modules.platform === 'android' && modules.mlkit) return createMlKitOcrEngine({ plugin: modules.mlkit, scratch: modules.scratch });
  return undefined;
}
