// Rota review model for the Phase 1 MOCK. Recognition is SIMULATED: the prototype
// never reads uploaded files. The review/diff rules below mirror the specification
// so the interface can be judged: never invent unknown fields, unresolved required
// fields block import, absent shifts are never silently deleted, import is a batch
// that can be undone, and the destination is restricted to the user's own calendar.
import type { EventDraft, EventPatch, EventSource, IanaZone } from '@synclife/contracts';
import { addDays, atTime, dateKey, isSameDay } from './dates';
import type { CalEvent, CalendarId } from './types';
import { SAM_CYCLE, shiftDef } from '../data/demo';
import { addLocalDays, LENIENT_DST, minutesToTime } from './zoned';
import { fingerprint } from './ids';
import { engine as defaultEngine, type UiEngine } from '../services/engine';

export type Confidence = 'high' | 'medium' | 'low';

export interface Field<T> {
  value: T;
  confidence: Confidence;
  /** Why the recogniser is unsure - shown next to the field. */
  note?: string;
}

export interface RotaRow {
  id: string;
  date: Date;
  /** Column in the source image (for evidence highlighting). */
  column: number;
  /** Exactly what the source cell shows (null = unreadable). Never edited. */
  source: string | null;
  code: Field<string | null>;
  start: Field<number | null>;
  end: Field<number | null>;
  breakMinutes: Field<number | null>;
  /** For cancellations: user must choose explicitly. */
  decision: 'keep' | 'remove' | null;
  include: boolean;
}

export type RowStatus = 'new' | 'changed' | 'duplicate' | 'cancelled' | 'off' | 'leave';

export interface Recognition {
  sourceName: string;
  isSample: boolean;
  personRow: Field<string>;
  dateRange: { start: Date; end: Date; confidence: Confidence };
  rows: RotaRow[];
}

export const CONFIDENCE_LABEL: Record<Confidence, string> = {
  high: 'High confidence',
  medium: 'Check this',
  low: 'Needs your answer',
};

interface SampleOverride {
  code?: string | null;
  source?: string | null;
  codeConfidence?: Confidence;
  codeNote?: string;
  endUnknown?: string;
  breakNote?: string;
}

/**
 * Planted recognition outcomes for the synthetic sample (row index -> override).
 * Row 0 is the Monday after this week; rows 0-6 overlap the published rota.
 */
const SAMPLE_OVERRIDES: Record<number, SampleOverride> = {
  1: { code: 'L', source: 'L' }, // published Night -> now Late: "changed"
  4: { codeConfidence: 'medium', codeNote: 'Smudged cell: read as “LD”, could be “L”.' },
  5: { code: 'OFF', source: 'OFF' }, // published Long day -> now off: cancellation candidate
  8: { source: 'E*', endUnknown: 'Handwritten change: end time not legible. Enter it from the source.' },
  9: { breakNote: 'Break taken from the template; not printed on the rota.' },
  10: { code: 'AL', source: 'AL' },
  13: { code: null, source: null, codeConfidence: 'low', codeNote: 'Cell unreadable. Choose the shift code from the source.' },
};

/** Offset (days after this week's Monday) where the sample rota starts. */
export const SAMPLE_START_OFFSET = 7;

/**
 * Simulated recognition result: a 14-day rota starting next Monday. It overlaps
 * the last published week (duplicates, one change, one cancellation) and adds a
 * new week, with planted uncertain and unreadable cells.
 */
export function sampleRecognition(anchor: Date, personName: string, sourceName: string, isSample: boolean): Recognition {
  const start = addDays(anchor, SAMPLE_START_OFFSET);
  const rows: RotaRow[] = Array.from({ length: 14 }, (_, i) => {
    const cycleCode: string = SAM_CYCLE[(i + SAMPLE_START_OFFSET + 14) % 14]!;
    const o = SAMPLE_OVERRIDES[i] ?? {};
    const code = o.code !== undefined ? o.code : cycleCode;
    const def = shiftDef(code);
    const isShift = def?.kind === 'shift';
    const unknown = code === null;
    const row: RotaRow = {
      id: `row-${i}`,
      date: addDays(start, i),
      column: i,
      source: o.source !== undefined ? o.source : code,
      code: { value: code, confidence: o.codeConfidence ?? 'high', note: o.codeNote },
      start: { value: isShift ? def!.start : null, confidence: unknown ? 'low' : 'high' },
      end: { value: isShift ? def!.end : null, confidence: unknown ? 'low' : 'high' },
      breakMinutes: { value: isShift ? def!.breakMinutes : null, confidence: 'high' },
      decision: null,
      include: true,
    };
    if (o.endUnknown) row.end = { value: null, confidence: 'low', note: o.endUnknown };
    if (o.breakNote) row.breakMinutes = { value: row.breakMinutes.value, confidence: 'medium', note: o.breakNote };
    return row;
  });
  return {
    sourceName,
    isSample,
    personRow: { value: `${personName.toUpperCase()} R. (row 4 of 9)`, confidence: 'high' },
    dateRange: { start, end: addDays(start, 13), confidence: 'high' },
    rows,
  };
}

/** Existing shifts in the destination calendar that start on the row's date. */
export function existingShiftsOn(events: CalEvent[], calendarId: CalendarId, day: Date): CalEvent[] {
  return events.filter((e) => e.calendarId === calendarId && e.type === 'shift' && isSameDay(e.start, day));
}

export function rowStatus(row: RotaRow, events: CalEvent[], calendarId: CalendarId): RowStatus {
  const existing = existingShiftsOn(events, calendarId, row.date);
  const def = shiftDef(row.code.value);
  if (def?.kind === 'off' || def?.kind === 'leave') {
    if (existing.length > 0) return 'cancelled';
    if (def.kind === 'leave') {
      // Same leave marker already imported (same source code on that day): a duplicate, not a new day.
      const already = events.some((e) => e.calendarId === calendarId && e.allDay && e.shiftCode === def.code && isSameDay(e.start, row.date));
      return already ? 'duplicate' : 'leave';
    }
    return 'off';
  }
  if (existing.length === 0) return 'new';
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
  /** Only shifts the user explicitly chose to remove. */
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
  for (const row of recognition.rows) {
    const status = rowStatus(row, events, ctx.calendarId);
    const existing = existingShiftsOn(events, ctx.calendarId, row.date);
    if (!row.include || status === 'duplicate' || status === 'off') {
      counts.skipped++;
      continue;
    }
    if (status === 'cancelled') {
      if (row.decision === 'remove') {
        plan.deletes.push(...existing);
        counts.removed++;
      } else counts.skipped++;
      continue;
    }
    const def = shiftDef(row.code.value);
    const date = dateKey(row.date);
    if (status === 'leave' && def) {
      plan.creates.push({
        id: ctx.newId(),
        calendarId: ctx.calendarUuid,
        title: def.title,
        kind: 'leave',
        timing: 'all-day',
        startDate: date,
        endDate: addLocalDays(date, 1),
        zone: ctx.zone,
        shiftCode: def.code,
        source,
      });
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
      location: 'Ward 7',
      breakMinutes: row.breakMinutes.value ?? 0,
      shiftCode: def.code,
      source,
    };
    if (status === 'changed' && existing.length > 0) {
      plan.updates.push({ existing: existing[0]!, patch: fields });
      plan.deletes.push(...existing.slice(1));
      counts.changed++;
    } else {
      plan.creates.push({ id: ctx.newId(), calendarId: ctx.calendarUuid, ...fields });
      counts.added++;
    }
  }
  return plan;
}
