// reviseDraft(): the review screen's way to answer an unresolved field or correct a
// reading. User-entered values get confidence 1 and keep the source evidence so
// the original reading stays visible. Pure; returns a new, validated batch.
import { err, isValidLocalDate, localTimeSchema, parseDraftBatch } from '@synclife/contracts';
import type { DraftBatch, DraftShift, FieldEvidence, LocalDate, LocalTime, Result, RotaTemplate } from '@synclife/contracts';
import { unresolvedFields } from './cells';
import { minutesOf } from './dates';
import { normaliseKey } from './text';

export interface DraftChanges {
  date?: LocalDate | null;
  code?: string | null;
  start?: LocalTime | null;
  end?: LocalTime | null;
  breakMinutes?: number | null;
}

const BY_USER = 'Entered by you.';

function userField<T>(old: FieldEvidence<T>, value: T | null): FieldEvidence<T> {
  const f: FieldEvidence<T> = { value, confidence: value === null ? 0 : 1, note: BY_USER };
  if (old.evidence) f.evidence = old.evidence;
  if (value !== null) f.source = 'user';
  return f;
}

export function reviseDraft(batch: DraftBatch, template: RotaTemplate, draftId: string, changes: DraftChanges): Result<DraftBatch> {
  if (template.id !== batch.templateId || template.ownerId !== batch.ownerId) return err('invalid', 'This template does not belong to the import.');
  const index = batch.shifts.findIndex((s) => s.draftId === draftId);
  if (index < 0) return err('not_found', 'That entry is not part of this import.');
  if (changes.date != null && !isValidLocalDate(changes.date)) return err('invalid', 'Enter a valid date.', { issues: [{ path: 'date', message: 'Expected YYYY-MM-DD' }] });
  for (const k of ['start', 'end'] as const) {
    const v = changes[k];
    if (v != null && !localTimeSchema.safeParse(v).success) return err('invalid', 'Enter a time as HH:mm.', { issues: [{ path: k, message: 'Expected HH:mm' }] });
  }
  if (changes.breakMinutes != null && (!Number.isInteger(changes.breakMinutes) || changes.breakMinutes < 0 || changes.breakMinutes > 1440)) {
    return err('invalid', 'Enter the break in whole minutes.', { issues: [{ path: 'breakMinutes', message: 'Expected 0 to 1440' }] });
  }
  const old = batch.shifts[index]!;
  const s: DraftShift = { ...old, unresolved: [...old.unresolved] };
  if ('date' in changes) s.date = userField(old.date, changes.date ?? null);
  if ('code' in changes) {
    if (changes.code === null || changes.code === undefined) {
      s.code = userField(old.code, null);
      s.kind = 'unknown';
    } else {
      // The template's code, or one of its aliases (v0.3): the draft always keeps the code itself.
      const key = normaliseKey(changes.code).replace(/ /g, '');
      const def = template.codes.find((c) => normaliseKey(c.code).replace(/ /g, '') === key) ?? template.codes.find((c) => (c.aliases ?? []).some((a) => normaliseKey(a).replace(/ /g, '') === key));
      if (!def) return err('invalid', 'Choose a code from your template.', { issues: [{ path: 'code', message: 'Unknown code' }] });
      s.code = userField(old.code, def.code);
      s.kind = def.kind;
      if (def.kind === 'shift') {
        const fromTemplate = (v: LocalTime | undefined): FieldEvidence<LocalTime> =>
          v ? { value: v, confidence: 1, note: `From your template for ${def.code}.`, source: 'template' } : { value: null, confidence: 0, note: `No time in your template for ${def.code}.` };
        if (!('start' in changes) && s.start.value === null) s.start = fromTemplate(def.start);
        if (!('end' in changes) && s.end.value === null) s.end = fromTemplate(def.end);
        if (!('breakMinutes' in changes) && s.breakMinutes.value === null && def.breakMinutes !== undefined) {
          s.breakMinutes = { value: def.breakMinutes, confidence: 1, note: 'From your template.', source: 'template' };
        }
      } else {
        s.start = { value: null, confidence: 0 };
        s.end = { value: null, confidence: 0 };
        s.breakMinutes = { value: null, confidence: 0 };
      }
    }
  }
  if ('start' in changes) s.start = userField(old.start, changes.start ?? null);
  if ('end' in changes) s.end = userField(old.end, changes.end ?? null);
  if ('breakMinutes' in changes) s.breakMinutes = userField(old.breakMinutes, changes.breakMinutes ?? null);
  s.endsNextDay = s.start.value !== null && s.end.value !== null ? minutesOf(s.end.value) <= minutesOf(s.start.value) : false;
  s.unresolved = unresolvedFields(s.kind, { date: s.date.value, code: s.code.value, start: s.start.value, end: s.end.value });
  const shifts = batch.shifts.map((x, i) => (i === index ? s : x));
  // A date the user entered for an unreadable column makes that column covered (v0.2 coveredDates).
  let { coveredDates, dateRange } = batch;
  if (s.date.value && batch.coveredDates && !batch.coveredDates.includes(s.date.value)) {
    coveredDates = [...batch.coveredDates, s.date.value].sort();
    dateRange = { start: coveredDates[0]!, end: coveredDates[coveredDates.length - 1]! };
  }
  return parseDraftBatch({ ...batch, shifts, ...(coveredDates ? { coveredDates } : {}), dateRange });
}
