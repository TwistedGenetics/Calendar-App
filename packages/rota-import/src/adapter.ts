// RotaAdapter implementation (contract v0.1) plus small review helpers for the UI.
import type { CalendarEvent, DraftBatch, ImportProposal, Result, RotaAdapter, RotaTemplate } from '@synclife/contracts';
import { approveProposal, undoReceipt } from './approve';
import { DEFAULT_THRESHOLDS, type Thresholds } from './cells';
import { compareBatch } from './compare';
import { extractDraftBatch } from './extract';
import { randomUuid } from './ids';
import type { OcrEngine } from './ocr';
import { reviseDraft, type DraftChanges } from './revise';

export interface RotaAdapterOptions {
  /** Engine used for `kind: 'image'` inputs. Without one, images are rejected with a typed `invalid` error. */
  ocrEngine?: OcrEngine;
  /** Batch ID source (default: random UUID v4). Inject a deterministic one in tests. */
  newId?: () => string;
  /** Templates compare() can use for batches it did not extract itself (zone and code labels). */
  templates?: RotaTemplate[];
  thresholds?: Thresholds;
}

export interface RotaImportAdapter extends RotaAdapter {
  /** Makes a template known to compare() (extract() registers its template automatically). */
  registerTemplate(template: RotaTemplate): void;
  /** Applies the user's answers/corrections to one draft and re-validates the batch. */
  reviseDraft(batch: DraftBatch, draftId: string, changes: DraftChanges): Result<DraftBatch>;
}

export function createRotaAdapter(options: RotaAdapterOptions = {}): RotaImportAdapter {
  const templates = new Map<string, RotaTemplate>();
  for (const t of options.templates ?? []) templates.set(t.id, t);
  const newId = options.newId ?? randomUuid;
  const thresholds = options.thresholds ?? DEFAULT_THRESHOLDS;

  return {
    async extract(input, template, ctx) {
      const result = await extractDraftBatch(input, template, ctx, { newId, thresholds, ...(options.ocrEngine ? { ocrEngine: options.ocrEngine } : {}) });
      if (result.ok) templates.set(template.id, template);
      return result;
    },
    compare(batch: DraftBatch, existing: CalendarEvent[]): ImportProposal {
      return compareBatch(batch, existing, templates.get(batch.templateId));
    },
    approve(proposal, decisions, repo, meta) {
      return approveProposal(proposal, decisions, repo, meta);
    },
    undo(receipt, repo, meta) {
      return undoReceipt(receipt, repo, meta);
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
