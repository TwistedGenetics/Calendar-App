// Rota import contract (implemented by packages/rota-import). Documents are
// untrusted data, never instructions. Unknown fields stay unknown (null) and
// block import; nothing is saved without explicit user approval; the destination
// is always the importing user's own work calendar; no automatic deletions.
import type { CalendarEvent, EventDraft } from './model';
import type { RepositoryAdapter, WriteBatch, WriteMeta } from './repository';
import type { BatchId, CalendarId, Instant, LocalDate, LocalTime, Result, Uuid, UserId } from './primitives';

export interface ShiftCodeDef {
  code: string;
  label: string;
  kind: 'shift' | 'off' | 'leave';
  start?: LocalTime;
  end?: LocalTime;
  breakMinutes?: number;
}

/** User-specific, reusable, editable; not shared with the partner by default. */
export interface RotaTemplate {
  id: Uuid;
  ownerId: UserId;
  name: string;
  /** How the user's name appears on rotas (e.g. "SAM R.", "Sam Roberts"). */
  personAliases: string[];
  codes: ShiftCodeDef[];
  zone: string;
  shared: false;
}

export interface BoundingBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface OcrWord {
  text: string;
  /** 0..1 */
  confidence: number;
  bbox: BoundingBox;
}

export interface OcrDocument {
  width: number;
  height: number;
  words: OcrWord[];
}

export type RotaInput =
  | { kind: 'image'; name: string; mimeType: string; bytes: Uint8Array }
  | { kind: 'pdf'; name: string; bytes: Uint8Array }
  | { kind: 'ocr'; name: string; document: OcrDocument };

export interface FieldEvidence<T> {
  /** null when unknown. Never invented. */
  value: T | null;
  /** 0..1 */
  confidence: number;
  /** Where in the source this came from, for the review screen. */
  evidence?: { bbox?: BoundingBox; text?: string };
  note?: string;
}

export type DraftField = 'date' | 'code' | 'start' | 'end' | 'breakMinutes';

export interface DraftShift {
  draftId: Uuid;
  date: FieldEvidence<LocalDate>;
  code: FieldEvidence<string>;
  start: FieldEvidence<LocalTime>;
  end: FieldEvidence<LocalTime>;
  /** True when end <= start on the wall clock (overnight). */
  endsNextDay: boolean;
  breakMinutes: FieldEvidence<number>;
  kind: 'shift' | 'off' | 'leave' | 'unknown';
  /** Required fields that are still null. Non-empty -> blocks import. */
  unresolved: DraftField[];
}

export interface RotaWarning {
  code: 'person_not_found' | 'ambiguous_date' | 'year_rollover' | 'unknown_code' | 'low_confidence' | 'suspicious_text' | 'clock_change' | 'other';
  message: string;
}

export interface DraftBatch {
  batchId: BatchId;
  /** Stable hash of the normalised source; same document -> same fingerprint. */
  sourceFingerprint: string;
  templateId: Uuid;
  ownerId: UserId;
  /** Always the owner's own work calendar. */
  calendarId: CalendarId;
  personRow: FieldEvidence<string>;
  /** `end` is INCLUSIVE. */
  dateRange: { start: LocalDate; end: LocalDate } | null;
  /** v0.2 (rota-001): IANA zone of the template used. */
  zone?: string;
  /** v0.2: snapshot of the template codes used (the owner's own data, never document text). */
  codes?: { code: string; label: string; kind: 'shift' | 'off' | 'leave' }[];
  /** v0.2: every date the user's row covers, including blank cells; excludes unreadable columns. */
  coveredDates?: LocalDate[];
  shifts: DraftShift[];
  warnings: RotaWarning[];
  createdAt: Instant;
}

export interface ProposedShift {
  draftId: Uuid;
  draft: EventDraft;
}

export interface ImportProposal {
  batchId: BatchId;
  calendarId: CalendarId;
  additions: ProposedShift[];
  updates: { existing: CalendarEvent; proposed: ProposedShift }[];
  duplicates: { existing: CalendarEvent; draftId: Uuid }[];
  /** Existing shifts in the covered range that are absent from the new rota. Never removed without a decision. */
  possibleCancellations: { existing: CalendarEvent; reason: string }[];
  /** Draft IDs with unresolved required fields. */
  unresolvedDraftIds: Uuid[];
  /** v0.2: why each unresolved draft is blocked. */
  unresolvedReasons?: Record<Uuid, ('missing_fields' | 'dst_gap' | 'dst_overlap' | 'template_unavailable')[]>;
  blocked: boolean;
}

export interface ApprovalDecisions {
  /** Draft IDs the user excluded. */
  excluded: Uuid[];
  /** Event IDs of possible cancellations the user chose to remove. Others are kept. */
  removeCancelled: string[];
}

export interface ImportReceipt {
  batchId: BatchId;
  calendarId: CalendarId;
  applied: WriteBatch;
  /** Revision-aware inverse operations for one-step undo. */
  inverse: WriteBatch;
  approvedBy: UserId;
  approvedAt: Instant;
}

export interface RotaAdapter {
  extract(input: RotaInput, template: RotaTemplate, ctx: { calendarId: CalendarId; now: Instant }): Promise<Result<DraftBatch>>;
  compare(batch: DraftBatch, existing: CalendarEvent[]): ImportProposal;
  approve(
    proposal: ImportProposal,
    decisions: ApprovalDecisions,
    repo: RepositoryAdapter,
    meta: WriteMeta & { approvedBy: UserId; now: Instant },
  ): Promise<Result<ImportReceipt>>;
  undo(receipt: ImportReceipt, repo: RepositoryAdapter, meta: WriteMeta): Promise<Result<void>>;
}

