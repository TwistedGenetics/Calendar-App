// Native text recognition for rota photos. The engine boundary (OcrEngine, OcrImage,
// OcrRecognizeOptions, OcrFailureReason) is contract v0.3 (packages/contracts rota.ts;
// rota-003 + platform-005); this file only declares the native plugin shapes. Output is
// the contract OcrDocument: words with confidence 0..1 and boxes in IMAGE PIXELS, origin
// top-left, for the upright image.
import type { OcrEngine } from '@synclife/contracts';

export type { OcrEngine, OcrImage, OcrRecognizeOptions } from '@synclife/contracts';

/** A native engine always states whether its confidences are real (contract: optional). */
export type NativeOcrEngine = OcrEngine & { readonly reportsConfidence: boolean };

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
/**
 * The part of @capacitor/filesystem the scratch files use. D is the directory type: the
 * bridge takes the plain string ('CACHE'); the package types it as its `Directory` enum,
 * whose values are those strings (plugin-compat.check.ts checks both).
 */
export interface FilesystemLike<D extends string = string> {
  writeFile(options: { path: string; data: string; directory: D; recursive?: boolean }): Promise<{ uri: string }>;
  deleteFile(options: { path: string; directory: D }): Promise<void>;
  rmdir?(options: { path: string; directory: D; recursive: boolean }): Promise<void>;
}
