// Runtime validators for contract v0.1-v0.3 (zod). v0.3 changes are additive (tests/v03.test.ts). Use at every trust boundary:
// repository responses, sync payloads, persisted cache, and rota extraction output.
// Objects are strict: unknown keys (for example a smuggled "role") are rejected.
import { z } from 'zod';
import type { Calendar, CalendarEvent, EventDraft, EventPatch } from './model';
import { CLEARABLE_EVENT_FIELDS } from './model';
import type { DraftBatch } from './rota';
import type { CalendarPatch, EventQuery, RevisionedWriteMeta, WriteBatch, WriteMeta } from './repository';
import type { ContractError, Result } from './primitives';

export function isValidZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export function isValidLocalDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

export const uuidSchema = z.string().uuid();
export const instantSchema = z.string().datetime({ offset: false, message: 'Expected an ISO 8601 UTC instant ending in Z' });
export const zoneSchema = z.string().refine(isValidZone, 'Unknown IANA time zone');
export const localDateSchema = z.string().refine(isValidLocalDate, 'Expected a valid YYYY-MM-DD date');
export const localTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected 24-hour HH:mm');
export const hexColorSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Expected #RRGGBB');

const weekdaySchema = z.enum(['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']);

export const recurrenceSchema = z
  .object({
    freq: z.enum(['daily', 'weekly', 'monthly', 'yearly']),
    interval: z.number().int().min(1).max(366),
    byWeekday: z.array(weekdaySchema).min(1).optional(),
    count: z.number().int().min(1).max(5000).optional(),
    until: localDateSchema.optional(),
    exceptions: z.array(localDateSchema).optional(),
  })
  .strict()
  .refine((r) => !(r.count !== undefined && r.until !== undefined), { message: 'Use count or until, not both', path: ['count'] });

const eventKindSchema = z.enum(['shift', 'rest', 'work', 'meeting', 'appointment', 'social', 'household', 'holiday', 'birthday', 'leave', 'reminder', 'other']);

const draftFields = {
  id: uuidSchema,
  calendarId: uuidSchema,
  title: z.string().trim().min(1).max(200),
  kind: eventKindSchema,
  location: z.string().max(300).optional(),
  notes: z.string().max(5000).optional(),
  breakMinutes: z.number().int().min(0).max(24 * 60).optional(),
  shiftCode: z.string().min(1).max(12).optional(),
  recurrence: recurrenceSchema.optional(),
  recurrenceOf: z.object({ seriesId: uuidSchema, originalStartDate: localDateSchema }).strict().optional(),
  source: z
    .object({
      type: z.enum(['manual', 'rota-import', 'ics-import']),
      importBatchId: uuidSchema.optional(),
      sourceFingerprint: z.string().min(8).max(128).optional(),
    })
    .strict()
    .optional(),
  /** v0.3 (ISS-060): read only on all-day leave on a work calendar; ignored elsewhere. */
  leaveCoversWork: z.boolean().optional(),
  zone: zoneSchema,
};

const serverFields = {
  householdId: uuidSchema,
  revision: z.number().int().min(1),
  createdBy: uuidSchema,
  updatedBy: uuidSchema,
  createdAt: instantSchema,
  updatedAt: instantSchema,
  deletedAt: instantSchema.optional(),
};

const timedShape = { timing: z.literal('timed'), start: instantSchema, end: instantSchema };
const allDayShape = { timing: z.literal('all-day'), startDate: localDateSchema, endDate: localDateSchema };

type Timing = { timing: 'timed'; start: string; end: string } | { timing: 'all-day'; startDate: string; endDate: string };
function checkOrder(e: Timing, ctx: z.RefinementCtx) {
  if (e.timing === 'timed' && Date.parse(e.end) <= Date.parse(e.start)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['end'], message: 'End must follow start' });
  }
  if (e.timing === 'all-day' && e.endDate <= e.startDate) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['endDate'], message: 'endDate is exclusive and must be after startDate' });
  }
}

export const calendarEventSchema = z
  .discriminatedUnion('timing', [
    z.object({ ...draftFields, ...serverFields, ...timedShape }).strict(),
    z.object({ ...draftFields, ...serverFields, ...allDayShape }).strict(),
  ])
  .superRefine(checkOrder);

export const eventDraftSchema = z
  .discriminatedUnion('timing', [z.object({ ...draftFields, ...timedShape }).strict(), z.object({ ...draftFields, ...allDayShape }).strict()])
  .superRefine(checkOrder);

const calendarBase = {
  id: uuidSchema,
  householdId: uuidSchema,
  name: z.string().trim().min(1).max(40),
  color: hexColorSchema,
  revision: z.number().int().min(1),
  createdAt: instantSchema,
  updatedAt: instantSchema,
};

export const calendarSchema = z.discriminatedUnion('kind', [
  z.object({ ...calendarBase, kind: z.literal('work'), ownerId: uuidSchema }).strict(),
  z.object({ ...calendarBase, kind: z.literal('family'), ownerId: z.null() }).strict(),
]);

const confidence = z.number().min(0).max(1);
const bbox = z.object({ x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number() }).strict();
const evidence = <T extends z.ZodTypeAny>(value: T) =>
  z
    .object({
      value: value.nullable(),
      confidence,
      evidence: z.object({ bbox: bbox.optional(), text: z.string().max(200).optional() }).strict().optional(),
      note: z.string().max(300).optional(),
      source: z.enum(['printed', 'template', 'user', 'inferred']).optional(),
    })
    .strict();

/** v0.3 (rota-003): a code's printed variants. Normalised (trimmed, upper-case) for the uniqueness checks. */
const aliasesSchema = z.array(z.string().trim().min(1).max(12)).max(10);
const normaliseCode = (code: string) => code.trim().toUpperCase();

export const draftBatchSchema = z
  .object({
    batchId: uuidSchema,
    sourceFingerprint: z.string().min(8).max(128),
    templateId: uuidSchema,
    ownerId: uuidSchema,
    calendarId: uuidSchema,
    personRow: evidence(z.string().max(120)),
    dateRange: z.object({ start: localDateSchema, end: localDateSchema }).strict().nullable(),
    zone: zoneSchema.optional(),
    codes: z
      .array(
        z
          .object({ code: z.string().min(1).max(12), label: z.string().min(1).max(40), kind: z.enum(['shift', 'off', 'leave']), aliases: aliasesSchema.optional() })
          .strict(),
      )
      .max(50)
      .optional(),
    page: z
      .object({ width: z.number().int().min(1).max(50_000), height: z.number().int().min(1).max(50_000), kind: z.enum(['source', 'normalised', 'pdf']) })
      .strict()
      .optional(),
    coveredDates: z.array(localDateSchema).max(400).optional(),
    shifts: z
      .array(
        z
          .object({
            draftId: uuidSchema,
            date: evidence(localDateSchema),
            code: evidence(z.string().max(12)),
            start: evidence(localTimeSchema),
            end: evidence(localTimeSchema),
            endsNextDay: z.boolean(),
            breakMinutes: evidence(z.number().int().min(0).max(1440)),
            kind: z.enum(['shift', 'off', 'leave', 'unknown']),
            unresolved: z.array(z.enum(['date', 'code', 'start', 'end', 'breakMinutes'])),
          })
          .strict(),
      )
      .max(400),
    warnings: z
      .array(
        z
          .object({
            code: z.enum(['person_not_found', 'ambiguous_date', 'year_rollover', 'unknown_code', 'low_confidence', 'suspicious_text', 'clock_change', 'other']),
            message: z.string().max(300),
          })
          .strict(),
      )
      .max(200),
    createdAt: instantSchema,
  })
  .strict()
  .superRefine((b, ctx) => {
    // v0.3: aliases are unique across the snapshot and never equal another code.
    if (!b.codes) return;
    const codes = new Set(b.codes.map((c) => normaliseCode(c.code)));
    const seen = new Set<string>();
    b.codes.forEach((c, i) => {
      (c.aliases ?? []).forEach((a, j) => {
        const n = normaliseCode(a);
        if (codes.has(n)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['codes', i, 'aliases', j], message: 'An alias cannot equal a code' });
        else if (seen.has(n)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['codes', i, 'aliases', j], message: 'Duplicate alias' });
        seen.add(n);
      });
    });
  });

// ---------- v0.2 (sync-001) validators for the remaining trust-boundary inputs

const patchShape = {
  title: draftFields.title,
  kind: draftFields.kind,
  location: draftFields.location.unwrap().nullable().optional(),
  notes: draftFields.notes.unwrap().nullable().optional(),
  breakMinutes: draftFields.breakMinutes.unwrap().nullable().optional(),
  shiftCode: draftFields.shiftCode.unwrap().nullable().optional(),
  recurrence: recurrenceSchema.nullable().optional(),
  recurrenceOf: draftFields.recurrenceOf.unwrap().nullable().optional(),
  source: draftFields.source.unwrap().nullable().optional(),
  leaveCoversWork: z.boolean().nullable().optional(),
  zone: zoneSchema,
  timing: z.enum(['timed', 'all-day']),
  start: instantSchema,
  end: instantSchema,
  startDate: localDateSchema,
  endDate: localDateSchema,
};

/**
 * Structural check of a patch: only patchable keys, `null` only for clearable fields,
 * non-empty, and a timing change must carry its full timing fields. Ordering checks
 * (end after start) need the stored event and are done after merging.
 */
export const eventPatchSchema = z
  .object(Object.fromEntries(Object.entries(patchShape).map(([k, v]) => [k, (v as z.ZodTypeAny).optional()])) as Record<string, z.ZodTypeAny>)
  .strict()
  .superRefine((p, ctx) => {
    if (Object.keys(p).length === 0) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Empty patch' });
    for (const key of ['title', 'kind', 'zone', 'timing', 'start', 'end', 'startDate', 'endDate']) {
      if (p[key] === null) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'Required field cannot be cleared' });
    }
    if (p.timing === 'timed' && (p.start === undefined || p.end === undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['timing'], message: 'Changing to timed requires start and end' });
    }
    if (p.timing === 'all-day' && (p.startDate === undefined || p.endDate === undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['timing'], message: 'Changing to all-day requires startDate and endDate' });
    }
  });

export const writeMetaSchema = z.object({ operationId: uuidSchema }).strict();
export const revisionedWriteMetaSchema = z.object({ operationId: uuidSchema, expectedRevision: z.number().int().min(1) }).strict();

const batchOperationSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('create'), draft: z.unknown() }).strict(),
  z.object({ op: z.literal('update'), id: uuidSchema, patch: z.unknown(), expectedRevision: z.number().int().min(1) }).strict(),
  z.object({ op: z.literal('delete'), id: uuidSchema, expectedRevision: z.number().int().min(1) }).strict(),
  z.object({ op: z.literal('restore'), id: uuidSchema, expectedRevision: z.number().int().min(1) }).strict(),
]);

export const writeBatchSchema = z
  .object({ batchId: uuidSchema, operations: z.array(batchOperationSchema).min(1).max(500) })
  .strict()
  .superRefine((b, ctx) => {
    b.operations.forEach((op, i) => {
      const inner = op.op === 'create' ? eventDraftSchema.safeParse(op.draft) : op.op === 'update' ? eventPatchSchema.safeParse(op.patch) : null;
      if (inner && !inner.success) {
        for (const issue of inner.error.issues) ctx.addIssue({ ...issue, path: ['operations', i, op.op === 'create' ? 'draft' : 'patch', ...issue.path] });
      }
    });
  });

export const eventQuerySchema = z
  .object({
    window: z.object({ start: instantSchema, end: instantSchema }).strict(),
    calendarIds: z.array(uuidSchema).max(10).optional(),
    includeDeleted: z.boolean().optional(),
  })
  .strict()
  .refine((q) => Date.parse(q.window.end) > Date.parse(q.window.start), { message: 'Window end must follow start', path: ['window', 'end'] });

export const calendarPatchSchema = z.object({ name: z.string().trim().min(1).max(40) }).strict();

/** Clearable fields, re-exported for implementations that merge patches. */
export const CLEARABLE_FIELDS: readonly string[] = CLEARABLE_EVENT_FIELDS;

function toError(error: z.ZodError): ContractError {
  return {
    code: 'invalid',
    message: 'Validation failed',
    issues: error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  };
}

function parseWith<T>(schema: z.ZodTypeAny, value: unknown): Result<T> {
  const r = schema.safeParse(value);
  return r.success ? { ok: true, value: r.data as T } : { ok: false, error: toError(r.error) };
}

export const parseCalendarEvent = (value: unknown): Result<CalendarEvent> => parseWith<CalendarEvent>(calendarEventSchema, value);
export const parseEventDraft = (value: unknown): Result<EventDraft> => parseWith<EventDraft>(eventDraftSchema, value);
export const parseCalendar = (value: unknown): Result<Calendar> => parseWith<Calendar>(calendarSchema, value);
export const parseDraftBatch = (value: unknown): Result<DraftBatch> => parseWith<DraftBatch>(draftBatchSchema, value);

export const parseEventPatch = (value: unknown): Result<EventPatch> => parseWith<EventPatch>(eventPatchSchema, value);
export const parseWriteMeta = (value: unknown): Result<WriteMeta> => parseWith<WriteMeta>(writeMetaSchema, value);
export const parseRevisionedWriteMeta = (value: unknown): Result<RevisionedWriteMeta> => parseWith<RevisionedWriteMeta>(revisionedWriteMetaSchema, value);
export const parseWriteBatch = (value: unknown): Result<WriteBatch> => parseWith<WriteBatch>(writeBatchSchema, value);
export const parseEventQuery = (value: unknown): Result<EventQuery> => parseWith<EventQuery>(eventQuerySchema, value);
export const parseCalendarPatch = (value: unknown): Result<CalendarPatch> => parseWith<CalendarPatch>(calendarPatchSchema, value);
