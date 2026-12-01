// Runtime validators for contract v0.1 (zod). Use at every trust boundary:
// repository responses, sync payloads, persisted cache, and rota extraction output.
// Objects are strict: unknown keys (for example a smuggled "role") are rejected.
import { z } from 'zod';
import type { Calendar, CalendarEvent, EventDraft } from './model';
import type { DraftBatch } from './rota';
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

const eventKindSchema = z.enum(['shift', 'work', 'meeting', 'appointment', 'social', 'household', 'holiday', 'birthday', 'leave', 'reminder', 'other']);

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
      type: z.enum(['manual', 'rota-import']),
      importBatchId: uuidSchema.optional(),
      sourceFingerprint: z.string().min(8).max(128).optional(),
    })
    .strict()
    .optional(),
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
    })
    .strict();

export const draftBatchSchema = z
  .object({
    batchId: uuidSchema,
    sourceFingerprint: z.string().min(8).max(128),
    templateId: uuidSchema,
    ownerId: uuidSchema,
    calendarId: uuidSchema,
    personRow: evidence(z.string().max(120)),
    dateRange: z.object({ start: localDateSchema, end: localDateSchema }).strict().nullable(),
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
            code: z.enum(['person_not_found', 'ambiguous_date', 'year_rollover', 'unknown_code', 'low_confidence', 'suspicious_text', 'other']),
            message: z.string().max(300),
          })
          .strict(),
      )
      .max(200),
    createdAt: instantSchema,
  })
  .strict();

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
