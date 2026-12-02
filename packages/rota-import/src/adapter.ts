// RotaAdapter implementation (contract v0.1) plus small review helpers for the UI.
import type { CalendarEvent, CalendarId, DraftBatch, ImportProposal, ImportReceipt, Instant, RepositoryAdapter, Result, RotaAdapter, RotaInput, RotaTemplate, UserId, WriteMeta } from '@synclife/contracts';
import { approveProposal, undoReceipt, type RotaApprovalDecisions } from './approve';
import { DEFAULT_THRESHOLDS, type Thresholds } from './cells';
import { compareBatch } from './compare';
import { extractDetailed, extractDraftBatch, type ExtractDetails, type PreprocessPass } from './extract';
import type { ImageDecoder, ImageLimits, ImagePreparer } from './image/index';
import { suggestFromLegend, type TemplateSuggestion } from './legend';
import type { PdfSource } from './pdf';
import { randomUuid } from './ids';
import type { OcrEngine } from './ocr';
import { reviseDraft, type DraftChanges } from './revise';

export interface RotaAdapterOptions {
  /** Engine used for `kind: 'image'` inputs (and scanned PDFs). Without one, images are rejected with a typed `invalid` error. */
  ocrEngine?: OcrEngine;
  /**
   * Decodes images to pixels so photos are preprocessed (straightened, flattened) before OCR.
   * Browser: createCanvasImageDecoder(), or 'auto' to use it wherever the runtime can decode.
   * Without a decoder, photos go to the engine as they are (far less accurate; see BENCHMARK.md).
   */
  imageDecoder?: ImageDecoder | 'auto';
  /** Budgets for untrusted images (see DEFAULT_IMAGE_LIMITS). */
  limits?: Partial<ImageLimits>;
  /**
   * Prepares photos (decode, straighten, clean). Browsers: createBrowserImagePreparer() runs it
   * in a worker (ISS-050). Default: on the calling thread with `imageDecoder`, in short steps.
   */
  imagePreparer?: ImagePreparer;
  /** false: send images to the engine as they are. */
  preprocess?: false | { passes?: PreprocessPass[] };
  /** PDF reader (text layer; rendering for scans). Without one, PDFs are rejected with a typed `invalid` error. */
  pdf?: PdfSource;
  /** Batch ID source (default: random UUID v4). Inject a deterministic one in tests. */
  newId?: () => string;
  /** Templates compare() can use for batches it did not extract itself (zone and code labels). */
  templates?: RotaTemplate[];
  thresholds?: Thresholds;
  /** Wall clock for undo's retention check when `undo()` is not given `now` (default: the device clock). */
  now?: () => Instant;
}

export interface ReadOptions {
  signal?: AbortSignal;
}

export interface RotaImportDetails extends ExtractDetails {
  /** Suggestions for the user's template from the rota's key (confirm before applying). */
  suggestions: TemplateSuggestion[];
}

export interface RotaImportAdapter extends RotaAdapter {
  /** extract() plus the page the evidence refers to, the rota's key and template suggestions. */
  extractDetailed(input: RotaInput, template: RotaTemplate, ctx: { calendarId: CalendarId; now: Instant }, options?: ReadOptions): Promise<Result<RotaImportDetails>>;
  /** extract() with cancellation: an aborted signal stops reading (reason `cancelled`). */
  extract(input: RotaInput, template: RotaTemplate, ctx: { calendarId: CalendarId; now: Instant }, options?: ReadOptions): Promise<Result<DraftBatch>>;
  /** Makes a template known to compare() (extract() registers its template automatically). */
  registerTemplate(template: RotaTemplate): void;
  /** Applies the user's answers/corrections to one draft and re-validates the batch. */
  reviseDraft(batch: DraftBatch, draftId: string, changes: DraftChanges): Result<DraftBatch>;
  /** approve() with the leave the user confirmed replaces work (rota-004 `leaveCoversWork`). */
  approve(proposal: ImportProposal, decisions: RotaApprovalDecisions, repo: RepositoryAdapter, meta: WriteMeta & { approvedBy: UserId; now: Instant }): Promise<Result<ImportReceipt>>;
  /** undo(); `now` is checked against the session's retention (ADR-021, reason 'restore_expired'). */
  undo(receipt: ImportReceipt, repo: RepositoryAdapter, meta: WriteMeta & { now?: Instant }): Promise<Result<void>>;
}

export function createRotaAdapter(options: RotaAdapterOptions = {}): RotaImportAdapter {
  const templates = new Map<string, RotaTemplate>();
  for (const t of options.templates ?? []) templates.set(t.id, t);
  const newId = options.newId ?? randomUuid;
  const thresholds = options.thresholds ?? DEFAULT_THRESHOLDS;

  const extractOptions = (read?: ReadOptions) => ({
    newId,
    thresholds,
    ...(options.ocrEngine ? { ocrEngine: options.ocrEngine } : {}),
    ...(options.imageDecoder ? { imageDecoder: options.imageDecoder } : {}),
    ...(options.preprocess !== undefined ? { preprocess: options.preprocess } : {}),
    ...(options.pdf ? { pdf: options.pdf } : {}),
    ...(options.limits ? { limits: options.limits } : {}),
    ...(options.imagePreparer ? { imagePreparer: options.imagePreparer } : {}),
    ...(read?.signal ? { signal: read.signal } : {}),
  });

  return {
    async extract(input, template, ctx, read?: ReadOptions) {
      const result = await extractDraftBatch(input, template, ctx, extractOptions(read));
      if (result.ok) templates.set(template.id, template);
      return result;
    },
    async extractDetailed(input, template, ctx, read?: ReadOptions) {
      const result = await extractDetailed(input, template, ctx, extractOptions(read));
      if (!result.ok) return result;
      templates.set(template.id, template);
      return { ok: true, value: { ...result.value, suggestions: suggestFromLegend(template, result.value.legend) } };
    },
    compare(batch: DraftBatch, existing: CalendarEvent[]): ImportProposal {
      return compareBatch(batch, existing, templates.get(batch.templateId));
    },
    approve(proposal, decisions, repo, meta) {
      return approveProposal(proposal, decisions, repo, meta);
    },
    undo(receipt, repo, meta: WriteMeta & { now?: Instant }) {
      return undoReceipt(receipt, repo, meta && meta.now === undefined && options.now ? { ...meta, now: options.now() } : meta);
    },
    registerTemplate(template) {
      templates.set(template.id, template);
    },
    reviseDraft(batch, draftId, changes) {
      const template = templates.get(batch.templateId);
      if (!template) return { ok: false, error: { code: 'invalid', message: 'The template for this import is not available.' } };
      return reviseDraft(batch, template, draftId, changes);
    },
  };
}
