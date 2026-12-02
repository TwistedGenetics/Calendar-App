# platform-005: the OCR engine boundary in the contract (native Vision / ML Kit engines)

**Stream:** E (Platform) · **Contract:** v0.2.0 → proposed v0.3 (additive) · **Status:** proposal, not merged

## Problem
Stream D declares `OcrImage` and `OcrEngine` in `packages/rota-import` (work in progress on its branch). Stream E implements the native engines (`apps/mobile/src/ocr`: Apple Vision on iOS, Google ML Kit on Android) and, because streams may not import each other, re-declares the same shape locally (`NativeOcrEngine`). Two copies can drift. Three semantics are also implicit today:
1. **Coordinates:** pixels, origin top-left, of the **upright** image (EXIF orientation applied). Vision reports normalised boxes with a bottom-left origin; ML Kit reports pixels of the upright image; both are converted.
2. **Confidence when an engine cannot report it.** `@capacitor-mlkit/text-recognition` 8.2 does not document per-word confidence, so the Android engine reports a fixed 0.5 (configurable). Stream D multiplies word confidence into field confidence, so most Android fields would be flagged *low confidence*: safe, but noisy.
3. **HEIC.** iPhone photos and screenshots may be HEIC. Vision reads HEIC; the rota importer's image validation accepts PNG, JPEG, WebP and TIFF only.

## Proposed change (additive)
```ts
// packages/contracts/src/rota.ts
export interface OcrImage { bytes: Uint8Array; mimeType: string }
export interface OcrEngine {
  /** Short identifier for reports; never document content. */
  readonly name: string;
  /** false: word confidence is a fixed placeholder, not a measurement. */
  readonly reportsConfidence?: boolean;
  /** Boxes in pixels, origin top-left, of the upright image. */
  recognize(image: OcrImage, options?: { signal?: AbortSignal }): Promise<Result<OcrDocument>>;
}
```
- Stream D: when `reportsConfidence === false`, ignore OCR confidence for the *low confidence* flag (still flag by parsing evidence); accept `image/heic` when the injected engine supports it (the Vision engine does).
- Alternative for Android confidence: a small first-party Kotlin plugin calling ML Kit's `Text.Element.getConfidence()` directly (one more unverified native file); only if Stream D's results need it.

## Impact
- Contracts (lead): two interfaces, documentation of the coordinate rule.
- Rota import (D): import the contract types; `reportsConfidence` and HEIC handling.
- Platform (E): replace the local `NativeOcrEngine` declaration with the contract type.
- UI: none.
