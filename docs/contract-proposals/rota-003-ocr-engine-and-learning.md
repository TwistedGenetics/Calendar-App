# rota-003: OCR engine interface in contracts, evidence page, learned code aliases

**Stream:** D (rota import) · **Status:** proposed · **Contract:** v0.2.0 → v0.3.0 (additive)

## 1. Move the OCR engine interface into `@synclife/contracts`
**Problem.** Stream E implements Apple Vision and ML Kit recognisers against `OcrEngine`, which lives in `packages/rota-import/src/ocr.ts`. Streams import shared types only from contracts.
**Proposal.** Move `OcrPixels`, `OcrImage`, `OcrRecognizeOptions` and `OcrEngine` unchanged into `rota.ts` (rules documented in `docs/rota-import/OCR-ENGINES.md`); rota-import re-exports them.
**Impact.** E imports from contracts; no behaviour change.

## 2. Say which page the evidence boxes refer to
**Problem.** For photos, `FieldEvidence.evidence.bbox` is in pixels of the *normalised* page (straightened and scaled), and for PDFs in page units ×2 (pages stacked). The UI cannot know this from the batch.
**Proposal.** `DraftBatch.page?: { width: number; height: number; kind: 'source' | 'normalised' | 'pdf' }`. The normalised page image itself stays out of the batch (`extractDetailed().page.png()` returns it on the device).
**Impact.** UI (A) draws evidence on the right image. Sync: none (batches are device-local).

## 3. Code aliases for learned mappings
**Problem.** When the user maps a printed "XT" to their "TR" (Training), learning can only add a new code "XT" with TR's definition, so events get `shiftCode: 'XT'`.
**Proposal.** `ShiftCodeDef.aliases?: string[]` (printed forms that mean this code; max 10, each ≤ 12 characters, unique across the template). Matching uses them; events keep the canonical code.
**Impact.** UI template editor shows aliases; rota-import switches `learnFromConfirmedImport` to `add-alias`-style suggestions for codes. Engine and sync: none.
