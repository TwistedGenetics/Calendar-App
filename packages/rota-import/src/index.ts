// @synclife/rota-import - Stream D. Implements RotaAdapter from @synclife/contracts v0.2.
// Browser-safe entry point: no Node built-ins are imported from here (enforced by
// tests/boundaries.test.ts). Node-only helpers (Tesseract CLI, file loaders) are in ./node.
// Documents are untrusted data. Unknown fields stay null. No automatic deletions.
export const ROTA_IMPORT_PACKAGE_STATUS = 'v0.2-implementation' as const;

export { createRotaAdapter } from './adapter';
export type { RotaAdapterOptions, RotaImportAdapter, RotaImportDetails, ReadOptions } from './adapter';
export { reviseDraft } from './revise';
export type { DraftChanges } from './revise';
export { compareBatch, eventIdFor, isDayMarker } from './compare';
export { approveProposal, undoReceipt, diffPatch, inversePatch, fullContentPatch, deletedEventDays, undoAvailableUntil, DEFAULT_DELETED_EVENT_DAYS } from './approve';
export type { UndoConflict, RotaApprovalDecisions } from './approve';
export { extractDraftBatch, extractDetailed, autoImageDecoder, DEFAULT_PASSES, BINARY_PASS, MAX_PDF_BYTES } from './extract';
export type { ExtractDetails, PageInfo, PreprocessPass } from './extract';
export { DEFAULT_THRESHOLDS } from './cells';
export type { Thresholds } from './cells';
export { fingerprintOcr, fingerprintBytes, normalisedOcrText } from './fingerprint';
export { sha256, sha256Hex, toHex } from './sha256';
export { validateOcrDocument, validateImage, sniffImageType, SUPPORTED_IMAGE_TYPES, MAX_IMAGE_BYTES, ocrError, OCR_ERROR_CODE, OCR_MESSAGES, engineDecodes } from './ocr';
// v0.3: the OCR engine boundary is defined in @synclife/contracts; re-exported for existing imports.
export type { OcrEngine, OcrImage, OcrPixels, OcrRecognizeOptions, OcrFailureReason } from './ocr';
export { validateTemplate } from './template';
export { looksSuspicious } from './text';
export { resolveLocal } from './dates';

// Image pipeline (pure TypeScript) and the browser image decoder.
export { preprocessRota, preprocessRotaAsync, createInThreadPreparer, applySteps, DEFAULT_PREPROCESS, createCanvasImageDecoder, checkImageHeader, encodePng, imageDimensions, grayOf, DEFAULT_IMAGE_LIMITS, resolveLimits } from './image/index';
export type { PreprocessOptions, PreprocessReport, PreprocessResult, ImagePreparer, PreparedPage, PrepareRequest, TransformStep, ImageDecoder, DecodeOptions, ImageLimits, ImageErrorReason, RgbaImage, GrayImage } from './image/index';

// OCR engines: WebAssembly Tesseract (in a worker or in-thread).
export { createTesseractWasmEngine, TesseractWasmSession, wasmSimdSupported, verifyAsset, toPgm } from './engines/tesseract-wasm';
export type { TesseractCoreFactory, TesseractCoreModule, TesseractWasmAssets, TesseractWasmEngineOptions } from './engines/tesseract-wasm';
export { createTesseractWorkerEngine } from './engines/tesseract-worker-client';
export type { TesseractWorkerEngineOptions, WorkerLike } from './engines/tesseract-worker-client';
export { installTesseractWorker } from './engines/tesseract-worker';
export { createBrowserOcrEngine, createBrowserImagePreparer, OCR_WORKER_FILE } from './engines/browser-engine';
export type { BrowserOcrEngineOptions, BrowserImagePreparerOptions } from './engines/browser-engine';
export { createWorkerPreparer } from './engines/prepare-client';
export type { WorkerPreparerOptions } from './engines/prepare-client';
export { VENDORED_TESSERACT, vendoredCoreFiles } from './engines/vendor-manifest';
export { parseTesseractTsv } from './engines/tesseract-tsv';
export { isLocalScriptUrl } from './engines/worker-protocol';

// Rota key (legend), template suggestions and learning from confirmed imports.
export { parseLegendText, suggestFromLegend, applyTemplateSuggestions } from './legend';
export type { LegendEntry, TemplateSuggestion } from './legend';
export { learnFromConfirmedImport } from './learn';
export type { LearnInput } from './learn';

// PDF (text layer through an injected pdf.js; scans rendered and read like photos).
export { createPdfJsSource, documentFromPdfText, MAX_PDF_PAGES } from './pdf';
export type { PdfSource, PdfPageText, PdfTextItem, PdfJsLike, PdfJsSourceOptions } from './pdf';
