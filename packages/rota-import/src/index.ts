// @synclife/rota-import - Stream D. Implements RotaAdapter from @synclife/contracts v0.1.
// Browser-safe entry point: no Node built-ins are imported from here (enforced by
// tests/boundaries.test.ts). The Node-only Tesseract CLI engine is in ./node.
// Documents are untrusted data. Unknown fields stay null. No automatic deletions.
export const ROTA_IMPORT_PACKAGE_STATUS = 'v0.1-implementation' as const;

export { createRotaAdapter } from './adapter';
export type { RotaAdapterOptions, RotaImportAdapter } from './adapter';
export { reviseDraft } from './revise';
export type { DraftChanges } from './revise';
export { compareBatch, eventIdFor } from './compare';
export { approveProposal, undoReceipt, diffPatch, inversePatch } from './approve';
export type { UndoConflict } from './approve';
export { extractDraftBatch } from './extract';
export { DEFAULT_THRESHOLDS } from './cells';
export type { Thresholds } from './cells';
export { fingerprintOcr, fingerprintBytes, normalisedOcrText } from './fingerprint';
export { sha256, sha256Hex, toHex } from './sha256';
export { validateOcrDocument, validateImage, sniffImageType, SUPPORTED_IMAGE_TYPES, MAX_IMAGE_BYTES } from './ocr';
export type { OcrEngine, OcrImage } from './ocr';
export { validateTemplate } from './template';
export { looksSuspicious } from './text';
export { resolveLocal } from './dates';
