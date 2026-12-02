// Native text recognition for rota photos. Declared locally (Stream D owns the
// OcrEngine boundary in packages/rota-import; these shapes match it
// structurally, so an engine built here can be passed to the rota importer
// without either package importing the other). Output is the contract
// OcrDocument: words with confidence 0..1 and boxes in IMAGE PIXELS, origin
// top-left, for the upright image.
import type { OcrDocument, Result } from '@synclife/contracts';

export interface OcrImage {
  bytes: Uint8Array;
  mimeType: string;
}

/** Same shape as packages/rota-import OcrEngine (see docs/contract-proposals/platform-005-native-ocr-engine.md). */
export interface NativeOcrEngine {
  /** Short identifier for reports; never includes document content. */
  readonly name: string;
  /** False when the engine cannot report per-word confidence (a fixed value is used instead). */
  readonly reportsConfidence: boolean;
  recognize(image: OcrImage, options?: { signal?: AbortSignal }): Promise<Result<OcrDocument>>;
}

/** Writes the image where the native plugin can read it and removes it afterwards. */
export interface OcrScratchFiles {
  /** Returns a file:// URL readable by the native plugin. */
  write(bytes: Uint8Array, extension: string): Promise<string>;
  remove(fileUrl: string): Promise<void>;
}

// ---------------------------------------------------------------- iOS (Apple Vision)

/** Normalised rectangle as Vision reports it: 0..1, origin BOTTOM-left, relative to the upright image. */
export interface VisionNormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VisionObservation {
  /** Top candidate string of a VNRecognizedTextObservation (one line of text). */
  text: string;
  /** VNRecognizedText.confidence (0..1) of that candidate. */
  confidence: number;
  box: VisionNormalizedRect;
  /** Per-word boxes from VNRecognizedText.boundingBox(for:), split on whitespace. */
  words?: { text: string; box: VisionNormalizedRect }[];
}

export interface VisionTextResult {
  /** Upright pixel size (EXIF orientation applied). */
  width: number;
  height: number;
  observations: VisionObservation[];
}

/**
 * The SYNC LIFE Vision plugin (apps/mobile/native/ios/VisionTextRecognitionPlugin.swift,
 * jsName "VisionTextRecognition"): VNRecognizeTextRequest on device, no network.
 */
export interface VisionTextRecognitionPlugin {
  recognizeText(options: { path: string; languages?: string[]; level?: 'accurate' | 'fast'; usesLanguageCorrection?: boolean }): Promise<VisionTextResult>;
}

// ---------------------------------------------------------------- Android (Google ML Kit)

export interface MlKitRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface MlKitTextElement {
  text: string;
  boundingBox?: MlKitRect;
  /** ML Kit Text.Element.getConfidence() (0..1) where the plugin exposes it. */
  confidence?: number;
}

export interface MlKitTextLine {
  text: string;
  boundingBox?: MlKitRect;
  confidence?: number;
  elements: MlKitTextElement[];
}

export interface MlKitTextBlock {
  text: string;
  boundingBox?: MlKitRect;
  lines: MlKitTextLine[];
}

/**
 * Subset of @capacitor-mlkit/text-recognition 8.2 (Capawesome, Apache-2.0):
 * TextRecognition.processImage({ path }) with the bundled Latin model. Boxes are
 * pixels of the upright input image. Confidence is optional because 8.2 does not
 * document it (the native ML Kit API has it).
 */
export interface MlKitTextRecognitionPlugin {
  processImage(options: { path: string; script?: string }): Promise<{ text: string; blocks: MlKitTextBlock[] }>;
}

/** Subset of @capacitor/filesystem used for the scratch copy. */
export interface FilesystemLike {
  writeFile(options: { path: string; data: string; directory: string; recursive?: boolean }): Promise<{ uri: string }>;
  deleteFile(options: { path: string; directory: string }): Promise<void>;
}
