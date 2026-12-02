// Rota review model for the Phase 1 MOCK. Recognition is SIMULATED: the prototype
// never reads uploaded files. The review/diff rules below mirror the specification
// so the interface can be judged: never invent unknown fields, unresolved required
// fields block import, absent shifts are never silently deleted, import is a batch
// that can be undone, and the destination is restricted to the user's own calendar.
import type { EventDraft, EventPatch, EventSource, IanaZone } from '@synclife/contracts';
import { addDays, atTime, dateKey, isSameDay } from './dates';
import type { CalEvent, CalendarId, UserId } from './types';
import { shiftDef, type ShiftCodeDef } from '../data/demo';
import { addLocalDays, LENIENT_DST, minutesToTime } from './zoned';
import { fingerprint } from './ids';
import { engine as defaultEngine, type UiEngine } from '../services/engine';

export type Confidence = 'high' | 'medium' | 'low';

export interface Field<T> {
  value: T;
  confidence: Confidence;
  /** Recogniser confidence as a percentage, when it reports one (shown to the user). */
  percent?: number;
  /** Why the recogniser is unsure - shown next to the field. */
  note?: string;
}

export interface RotaRow {
  id: string;
  date: Date;
  /** Column (or row) in the source image, for evidence highlighting. */
  column: number;
  /** Exactly what the source cell shows (null = unreadable). Never edited. */
  source: string | null;
  code: Field<string | null>;
  start: Field<number | null>;
  end: Field<number | null>;
  breakMinutes: Field<number | null>;
  /** For shifts missing from the new rota: the user must choose explicitly. */
  decision: 'keep' | 'remove' | null;
  include: boolean;
}

export type RowStatus = 'new' | 'changed' | 'duplicate' | 'cancelled' | 'off' | 'leave';

export interface Recognition {
  sourceName: string;
  isSample: boolean;
  /** Which synthetic document this is (drawn by the review screen). */
  layout: 'week-table' | 'ward-grid';
  title: string;
  personRow: Field<string>;
  dateRange: { start: Date; end: Date; confidence: Confidence };
  rows: RotaRow[];
}

export const CONFIDENCE_LABEL: Record<Confidence, string> = {
  high: 'High confidence',
  medium: 'Check this',
  low: 'Needs your answer',
};

interface SampleCell {
  code: string | null;
  /** What the cell shows when it differs from the code ("D*" = handwritten change). */
  source?: string | null;
  codeConfidence?: Confidence;
  codeNote?: string;
  /** Uncertain times: the recogniser's confidence percentage. */
  timePercent?: number;
  endUnknown?: string;
  breakNote?: string;
}

/**
 * Jamie's sample: the rota photographed in the owner's mockup, "Work Rota – w/c
 * 7 Dec 2026" (next week for the screenshot clock). Against the demo calendar:
 * two new shifts, Wednesday's night is already there, Thursday is a rest day and
 * Friday changes Night -> Day with an uncertain time (67% confidence).
 */
const JAMIE_SAMPLE: SampleCell[] = [{ code: 'D' }, { code: 'N' }, { code: 'N' }, { code: 'OFF' }, { code: 'D', timePercent: 67 }];

/**
 * Sam's sample keeps the planted review cases: a two-week ward rota starting with
 * Sam's last published week (a duplicate, a change, a shift missing from the new
 * rota) and adding a new week with a smudged code, an illegible handwritten end
 * time, an unreadable cell, annual leave and a template-only break.
 */
const SAM_SAMPLE: SampleCell[] = [
  { code: 'OFF' },
  { code: 'L' }, // published Day -> now Late: "changed"
  { code: 'OFF' },
  { code: 'OFF' },
  { code: 'D', codeConfidence: 'medium', codeNote: 'Smudged cell: read as “D”, could be “L”.' },
  { code: 'OFF' }, // published Night -> missing from the new rota: keep or remove?
  { code: 'N' }, // published Night -> already in the calendar
  { code: 'D' },
  { code: 'D', source: 'D*', endUnknown: 'Handwritten change: end time not legible. Enter it from the source.' },
  { code: 'L', breakNote: 'Break taken from the template; not printed on the rota.' },
  { code: 'AL' },
  { code: 'N' },
  { code: 'OFF' },
  { code: null, source: null, codeConfidence: 'low', codeNote: 'Cell unreadable. Choose the shift code from the source.' },
];

/** Days after this week's Monday where each sample starts (Mon 7 Dec and Mon 28 Dec 2026 for the screenshot clock). */
export const SAMPLE_START_OFFSET: Record<UserId, number> = { jamie: 7, sam: 28 };

const SHORT_MONTH = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });

/**
 * Simulated recognition result for the synthetic sample of the signed-in user.
 * The prototype never reads uploaded files: every upload shows this result.
 */
export function sampleRecognition(anchor: Date, user: UserId, personName: string, sourceName: string, isSample: boolean): Recognition {
  const cells = user === 'jamie' ? JAMIE_SAMPLE : SAM_SAMPLE;
  const start = addDays(anchor, SAMPLE_START_OFFSET[user]);
  const rows: RotaRow[] = cells.map((cell, i) => {
    const code = cell.code;
    const def = shiftDef(code);
    const isShift = def?.kind === 'shift';
    const timeConfidence: Confidence = code === null ? 'low' : cell.timePercent !== undefined ? 'medium' : 'high';
    const time = (value: number | null): Field<number | null> =>
      cell.timePercent !== undefined ? { value, confidence: timeConfidence, percent: cell.timePercent } : { value, confidence: timeConfidence };
    const row: RotaRow = {
      id: `row-${i}`,
      date: addDays(start, i),
      column: i,
      source: cell.source !== undefined ? cell.source : code,
      code: cell.codeNote ? { value: code, confidence: cell.codeConfidence ?? 'high', note: cell.codeNote } : { value: code, confidence: cell.codeConfidence ?? 'high' },
      start: time(isShift ? def!.start : null),
      end: time(isShift ? def!.end : null),
      breakMinutes: { value: isShift ? def!.breakMinutes : null, confidence: 'high' },
      decision: null,
      include: true,
    };
    if (cell.endUnknown) row.end = { value: null, confidence: 'low', note: cell.endUnknown };
    if (cell.breakNote) row.breakMinutes = { value: row.breakMinutes.value, confidence: 'medium', note: cell.breakNote };
    return row;
  });
  return {
    sourceName,
    isSample,
    layout: user === 'jamie' ? 'week-table' : 'ward-grid',
    title: user === 'jamie' ? `Work Rota – w/c ${SHORT_MONTH.format(start)} ${start.getFullYear()}` : 'Ward 7 staff rota',
    personRow: { value: user === 'jamie' ? `${personName} (whole sheet)` : `${personName.toUpperCase()} R. (row 4 of 9)`, confidence: 'high' },
    dateRange: { start, end: addDays(start, cells.length - 1), confidence: 'high' },
    rows,
  };
}

/** Confidence percentage of an uncertain (but readable) time the user should check, or null. */
export function uncertainTime(row: RotaRow): number | null {
  if (!row.include || shiftDef(row.code.value)?.kind !== 'shift') return null;
  const field = [row.start, row.end].find((f) => f.confidence === 'medium' && f.value !== null);
  return field ? (field.percent ?? 0) : null;
}

/** Existing timed shifts in the destination calendar that start on the row's date. */
export function existingShiftsOn(events: CalEvent[], calendarId: CalendarId, day: Date): CalEvent[] {
  return events.filter((e) => e.calendarId === calendarId && e.type === 'shift' && !e.allDay && isSameDay(e.start, day));
}

/** Existing all-day rota markers (OFF or annual leave) in the destination calendar on the row's date. */
export function existingMarkersOn(events: CalEvent[], calendarId: CalendarId, day: Date, code?: string): CalEvent[] {
  return events.filter(
    (e) => e.calendarId === calendarId && !!e.allDay && !!e.shiftCode && (code === undefined || e.shiftCode === code) && isSameDay(e.start, day),
  );
}

export function rowStatus(row: RotaRow, events: CalEvent[], calendarId: CalendarId): RowStatus {
  const existing = existingShiftsOn(events, calendarId, row.date);
  const def = shiftDef(row.code.value);
  if (def?.kind === 'off' || def?.kind === 'leave') {
    // A shift on a day the new rota says is off: never removed silently.
    if (existing.length > 0) return 'cancelled';
    // The same marker already imported: a duplicate, not a new day.
    if (existingMarkersOn(events, calendarId, row.date, def.code).length > 0) return 'duplicate';
    return def.kind;
  }
  if (existing.length === 0) return existingMarkersOn(events, calendarId, row.date).length > 0 ? 'changed' : 'new';
  const same = existing.some(
    (e) =>
      e.shiftCode === row.code.value &&
      row.start.value !== null &&
      row.end.value !== null &&
      e.start.getTime() === atTime(row.date, row.start.value).getTime(),
  );
  return same ? 'duplicate' : 'changed';
}

/** Problems that block import for this row, in plain language. */
export function rowIssues(row: RotaRow, status: RowStatus): string[] {
  if (!row.include) return [];
  const issues: string[] = [];
  if (status === 'cancelled' && row.decision === null) {
    issues.push('Not on the new rota: choose keep or remove.');
    return issues;
  }
  if (row.code.value === null) issues.push('Shift code missing.');
  const def = shiftDef(row.code.value);
  if (def?.kind === 'shift') {
    if (row.start.value === null) issues.push('Start time missing.');
    if (row.end.value === null) issues.push('End time missing.');
    if (row.start.value !== null && row.end.value !== null && row.start.value === row.end.value) {
      issues.push('End must follow start.');
    }
  }
  return issues;
}

/** Stable fingerprint of the (simulated) source document: same rota, same fingerprint. */
export function recognitionFingerprint(rec: Recognition): string {
  return fingerprint(`${rec.sourceName}|${dateKey(rec.dateRange.start)}|${rec.rows.map((r) => r.source ?? '?').join(',')}`);
}

/** Contract writes for one import, applied later as ONE atomic WriteBatch. */
export interface ImportPlan {
  creates: EventDraft[];
  /** Changed shifts are updated in place (revision-checked), keeping their identity. */
  updates: { existing: CalEvent; patch: EventPatch }[];
  /** Only shifts the user explicitly chose to remove, and rest-day markers a new shift replaces. */
  deletes: CalEvent[];
  counts: { added: number; changed: number; removed: number; skipped: number };
}

export interface ImportContext {
  /** Destination slot; always the importing user's own work calendar. */
  calendarId: CalendarId;
  /** Destination contract calendar id. */
  calendarUuid: string;
  batchId: string;
  sourceFingerprint: string;
  zone: IanaZone;
  newId: () => string;
  /** Where the shifts take place (from the user's template). */
  location?: string;
  engine?: UiEngine;
}

export function planImport(recognition: Recognition, events: CalEvent[], ctx: ImportContext): ImportPlan {
  const engine = ctx.engine ?? defaultEngine;
  const plan: ImportPlan = { creates: [], updates: [], deletes: [], counts: { added: 0, changed: 0, removed: 0, skipped: 0 } };
  const { counts } = plan;
  const source: EventSource = { type: 'rota-import', importBatchId: ctx.batchId, sourceFingerprint: ctx.sourceFingerprint };
  const at = (date: string, minutes: number) => {
    const r = engine.resolveLocalDateTime(date, minutesToTime(minutes), ctx.zone, LENIENT_DST);
    return r.ok ? r.instant : null;
  };
  // Rest days and leave are all-day markers ("Jamie – OFF"); they never block Together Time.
  const marker = (date: string, def: ShiftCodeDef): EventDraft => ({
    id: ctx.newId(),
    calendarId: ctx.calendarUuid,
    title: def.title,
    kind: def.kind === 'leave' ? 'leave' : 'other',
    timing: 'all-day',
    startDate: date,
    endDate: addLocalDays(date, 1),
    zone: ctx.zone,
    shiftCode: def.code,
    source,
  });
  for (const row of recognition.rows) {
    const status = rowStatus(row, events, ctx.calendarId);
    const existing = existingShiftsOn(events, ctx.calendarId, row.date);
    const def = shiftDef(row.code.value);
    const date = dateKey(row.date);
    if (!row.include || status === 'duplicate') {
      counts.skipped++;
      continue;
    }
    if (status === 'cancelled') {
      if (row.decision === 'remove' && def) {
        plan.deletes.push(...existing);
        plan.creates.push(marker(date, def));
        counts.removed++;
      } else counts.skipped++;
      continue;
    }
    if ((status === 'off' || status === 'leave') && def) {
      plan.creates.push(marker(date, def));
      counts.added++;
      continue;
    }
    if (!def || row.start.value === null || row.end.value === null) {
      counts.skipped++;
      continue;
    }
    const overnight = row.end.value <= row.start.value;
    const start = at(date, row.start.value);
    const end = at(overnight ? addLocalDays(date, 1) : date, row.end.value);
    if (!start || !end) {
      counts.skipped++;
      continue;
    }
    const fields = {
      title: def.title,
      kind: 'shift' as const,
      timing: 'timed' as const,
      start,
      end,
      zone: ctx.zone,
      ...(ctx.location ? { location: ctx.location } : {}),
      breakMinutes: row.breakMinutes.value ?? 0,
      shiftCode: def.code,
      source,
    };
    if (status === 'changed' && existing.length > 0) {
      plan.updates.push({ existing: existing[0]!, patch: fields });
      plan.deletes.push(...existing.slice(1));
      counts.changed++;
    } else if (status === 'changed') {
      // A shift on a day previously published as OFF or leave: the marker is replaced.
      plan.deletes.push(...existingMarkersOn(events, ctx.calendarId, row.date));
      plan.creates.push({ id: ctx.newId(), calendarId: ctx.calendarUuid, ...fields });
      counts.changed++;
    } else {
      plan.creates.push({ id: ctx.newId(), calendarId: ctx.calendarUuid, ...fields });
      counts.added++;
    }
  }
  return plan;
}
