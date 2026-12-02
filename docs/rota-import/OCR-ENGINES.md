# Rota import: OCR engines and how to plug them in (Stream D)

All text recognition is on the device. The rota adapter only knows the `OcrEngine` interface (`packages/rota-import/src/ocr.ts`); engines are injected by the host app. Nothing here enables image upload in the product: that stays behind the Phase 4 gate.

## The interface (what Stream E's native recognisers implement)

```ts
import type { OcrDocument, Result } from '@synclife/contracts';

interface OcrPixels { width: number; height: number; channels: 1 | 4; data: Uint8Array | Uint8ClampedArray }

interface OcrImage {
  bytes: Uint8Array;        // encoded PNG/JPEG/WebP/TIFF; for preprocessed images a PNG made on first access
  mimeType: string;
  pixels?: OcrPixels;       // the same image decoded (row-major, no padding)
}

interface OcrRecognizeOptions {
  signal?: AbortSignal;
  preprocessed?: boolean;   // levelled, flattened, rules removed, letters ~32 px high
}

interface OcrEngine {
  readonly name: string;            // e.g. "apple-vision ios17"; never document content
  readonly acceptsPixels?: boolean; // true: read `pixels`, and the adapter skips the PNG
  recognize(image: OcrImage, options?: OcrRecognizeOptions): Promise<Result<OcrDocument>>;
  dispose?(): Promise<void>;
}
```

Rules for every implementation:
1. **On-device only.** No network, upload, caching or logging of the image or the text. Honour `signal` (abort and return an error).
2. **Coordinates.** `OcrDocument.width/height` are the pixel size of the image the engine was given (`pixels` if present, otherwise the decoded `bytes` after EXIF orientation). Every `OcrWord.bbox` is in those pixels: origin top-left, y down, `x0 <= x1`, `y0 <= y1`.
   - Apple Vision returns normalised boxes with the origin at the bottom left: `x0 = minX * W`, `x1 = maxX * W`, `y0 = (1 - maxY) * H`, `y1 = (1 - minY) * H`. Use `VNRecognizeTextRequest` with `.accurate`, `usesLanguageCorrection = false` (rota codes are not words), `recognitionLanguages = ["en-GB"]`, and split each `VNRecognizedText` into words with `boundingBox(for: range)`.
   - ML Kit (`TextRecognizer`, Latin): use `Text.TextBlock → Line → Element`; one element is one word, and `boundingBox` is already in image pixels.
3. **Words, not lines.** One `OcrWord` per whitespace-separated token, text NFC-normalised, at most 200 characters, at most 20,000 words (return `invalid` beyond that).
4. **Confidence 0..1** from the platform: the word's if available, otherwise its line's (Vision: `VNRecognizedText.confidence`; ML Kit: `Element.getConfidence()` where available). When the platform has none, report **0.7**. Never report 1.0 for a value the engine did not score: values below 0.6 are highlighted for the user and below 0.25 are treated as unreadable.
5. **Errors:** `invalid` for images it cannot read, `unknown` for engine failures. Never throw.
6. The adapter re-validates the result (`validateOcrDocument`) and treats it as untrusted.

The adapter sends native engines the **preprocessed** page when the host also injects an `ImageDecoder` (recommended), so Vision and ML Kit see a straightened, evenly lit page and the evidence boxes match the page returned by `extractDetailed().page`. For a raw-photo engine call, omit the decoder.

## WebAssembly Tesseract (browser, PWA, Electron renderer)

Vendored in `packages/rota-import/vendor/tesseract` (see its README for versions, licences and SHA-256s). Build the worker and copy the verified files into the app's own static folder:

```sh
node --import tsx packages/rota-import/scripts/bundle-worker.ts apps/web/public/ocr   # or the desktop/mobile web folder
```

```ts
import { createCanvasImageDecoder, createRotaAdapter, createTesseractWorkerEngine, vendoredCoreFiles, wasmSimdSupported } from '@synclife/rota-import';

const files = vendoredCoreFiles(wasmSimdSupported());          // SIMD build when supported
const readAsset = (name: string) => fetch(`/ocr/${name}`).then((r) => r.arrayBuffer()).then((b) => new Uint8Array(b)); // host code, same origin
const ocrEngine = createTesseractWorkerEngine({
  createWorker: () => new Worker('/ocr/rota-ocr-worker.js'),    // classic worker
  coreScriptUrl: `/ocr/${files.script}`,
  loadWasm: () => readAsset(files.wasm),
  loadLangData: () => readAsset('eng.traineddata'),
});
const rota = createRotaAdapter({ ocrEngine, imageDecoder: createCanvasImageDecoder() });
```

- The worker loads the core only from the app's own origin (`https:` same origin, `capacitor://` or `app://` same host, or `file:`); a CDN URL is refused. The `.wasm` and `.traineddata` must match the pinned SHA-256, or the engine refuses to start.
- **Content-Security-Policy:** `script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'`. No `'unsafe-eval'` is needed (the core uses the WebIDL binder, not embind). Verified in Chrome by `tests/browser.test.ts` with `default-src 'none'`.
- Size: about 2.9 MB WebAssembly and 4.1 MB language data, loaded once per worker. Abort or a timeout (default 120 s per image) terminates the worker; the next call starts a new one.
- In-thread use (Node tests, benchmark, Electron main): `createTesseractWasmEngine({ load })`, or `createNodeTesseractWasmEngine()` from `@synclife/rota-import/node`.

## PDF

Inject pdf.js: `createRotaAdapter({ pdf: createPdfJsSource(pdfjsLib), ocrEngine, imageDecoder })`. The text layer is read when present (no OCR); scanned PDFs are rendered (pdf.js canvas factory, or OffscreenCanvas in browsers) and read through the photo pipeline. pdf.js is opened with `isEvalSupported: false`, `enableXfa: false`, `disableFontFace: true`; at most 10 pages and 25 MB.

## Node (development and benchmark only)

`@synclife/rota-import/node`: `TesseractCliOcrEngine` (PSM 4 for raw images, 6 for preprocessed), `createNodeTesseractWasmEngine`, `createNodeImageDecoder` (PNG built in; JPEG/WebP through sharp when installed), `decodePng`.
