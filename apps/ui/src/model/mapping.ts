// Thin mapping layer between the shared contract and the UI view models.
//   contract -> view:  toViewCalendar, toViewEvent(s)
//   view -> contract:  draftFromEditor, patchFromEditor, copyAsDraft, inversePatch
// Wall-clock times typed by the user are resolved to UTC instants explicitly
// through the engine seam (DST policy: reject ambiguous and non-existent times
// with an explanation), never by implicit Date arithmetic.
import { DEFAULT_DST_POLICY, err, ok, parseEventDraft } from '@synclife/contracts';
import type {
  AllDayEvent,
  AvailabilityRules,
  Calendar,
  CalendarEvent,
  EventDraft,
  EventPatch,
  IanaZone,
  LocalDate,
  LocalTime,
  Result,
  RotaCoverage,
  TimedEvent,
} from '@synclife/contracts';
import { ENGINE_DEFAULT_RULES } from '@synclife/contracts';
import { parseDateKey } from '../domain/dates';
import type { CalEvent, CalendarDef, CalendarId, TogetherSettings } from '../domain/types';
import type { Coverage } from '../domain/together';
import { addLocalDays, minutesToTime, timeToMinutes } from '../domain/zoned';
import type { UiEngine } from '../services/engine';
import type { HouseholdIndex } from './household';

// ------------------------------------------------------------------ helpers

const SERVER_FIELDS = ['householdId', 'revision', 'createdBy', 'updatedBy', 'createdAt', 'updatedAt', 'deletedAt'] as const;

export function stripServerFields(e: CalendarEvent): EventDraft {
  const copy: Record<string, unknown> = { ...e };
  for (const k of SERVER_FIELDS) delete copy[k];
  return copy as EventDraft;
}

const TIMING_FIELDS = ['start', 'end', 'startDate', 'endDate'] as const;

/**
 * Presentation only (the conflict view's "your version"): applies a patch to an event
 * and validates the result as a draft. `null` (v0.2) or `undefined` clears an optional
 * field. The repository applies real patches; this never writes anything.
 */
export function applyPatch(existing: CalendarEvent, patch: EventPatch): Result<EventDraft> {
  if (!patch || typeof patch !== 'object') return err('invalid', 'Patch must be an object');
  if ('id' in patch || 'calendarId' in patch) {
    return err('invalid', 'An event keeps its id and calendar. Delete it and create a new one to move it.', {
      issues: [{ path: 'calendarId', message: 'Cannot be changed by an update' }],
    });
  }
  const base: Record<string, unknown> = { ...stripServerFields(existing) };
  if (patch.timing && patch.timing !== existing.timing) for (const k of TIMING_FIELDS) delete base[k];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || v === null) delete base[k];
    else base[k] = v;
  }
  return parseEventDraft(base);
}

// ------------------------------------------------------------------ contract -> view

export function toViewCalendar(c: Calendar, index: HouseholdIndex, previous?: CalendarDef): CalendarDef | null {
  const slot = index.calendarSlots[c.id];
  if (!slot) return null;
  // Colour stays a per-device viewer preference (ISS-006): keep a customised colour, follow the shared default otherwise.
  const customised = previous && previous.colour.toUpperCase() !== previous.defaultColour.toUpperCase();
  return {
    id: slot,
    contractId: c.id,
    revision: c.revision,
    name: c.name,
    kind: c.kind,
    ownerId: c.kind === 'work' ? (index.userSlots[c.ownerId] ?? null) : null,
    colour: customised ? previous!.colour : c.color.toUpperCase(),
    defaultColour: c.color.toUpperCase(),
    visible: previous?.visible ?? true,
  };
}

function viewTiming(e: CalendarEvent): { start: Date; end: Date; allDay?: true } {
  if (e.timing === 'timed') return { start: new Date(e.start), end: new Date(e.end) };
  // All-day events are whole local days wherever the viewer is.
  return { start: parseDateKey(e.startDate)!, end: parseDateKey(e.endDate)!, allDay: true };
}

/** One non-recurring contract event as a view event (null if its calendar is not in the household). */
export function toViewEvent(e: CalendarEvent, index: HouseholdIndex): CalEvent | null {
  const calendarId = index.calendarSlots[e.calendarId];
  if (!calendarId) return null;
  const v: CalEvent = {
    id: e.id,
    eventId: e.id,
    revision: e.revision,
    calendarId,
    title: e.title,
    type: e.kind,
    ...viewTiming(e),
    authorId: index.userSlots[e.createdBy] ?? null,
  };
  if (e.location !== undefined) v.location = e.location;
  if (e.notes !== undefined) v.notes = e.notes;
  if (e.breakMinutes !== undefined) v.breakMinutes = e.breakMinutes;
  if (e.shiftCode !== undefined) v.shiftCode = e.shiftCode;
  if (e.source?.importBatchId) v.importBatchId = e.source.importBatchId;
  return v;
}

const DAY_MS = 86_400_000;

/**
 * View events for every live (non-deleted) record, sorted by start. Recurring
 * series are expanded by the engine within roughly a year either side of `now`.
 */
export function toViewEvents(records: Iterable<CalendarEvent>, index: HouseholdIndex, now: Date, engine: UiEngine): CalEvent[] {
  const out: CalEvent[] = [];
  const window = { start: new Date(now.getTime() - 400 * DAY_MS).toISOString(), end: new Date(now.getTime() + 800 * DAY_MS).toISOString() };
  for (const e of records) {
    if (e.deletedAt) continue;
    const base = toViewEvent(e, index);
    if (!base) continue;
    if (!e.recurrence) {
      out.push(base);
      continue;
    }
    for (const o of engine.expandEvents([e], window)) {
      out.push({ ...base, id: `${e.id}::${o.occurrenceDate}`, start: new Date(o.start), end: new Date(o.end), recurring: true });
    }
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function coverageToContract(coverage: Coverage, index: HouseholdIndex): RotaCoverage[] {
  return (Object.keys(coverage) as (keyof Coverage)[])
    .filter((slot) => index.userIds[slot])
    .map((slot) => ({ userId: index.userIds[slot], knownUntil: coverage[slot] }));
}

export function rulesFromSettings(s: TogetherSettings): AvailabilityRules {
  return {
    ...ENGINE_DEFAULT_RULES,
    wakeStart: minutesToTime(s.wakeStart),
    wakeEnd: minutesToTime(s.wakeEnd),
    travelMinutes: s.commuteMinutes,
    restAfterNightMinutes: s.restAfterNightMinutes,
    minWindowMinutes: s.minWindowMinutes,
  };
}

// ------------------------------------------------------------------ view -> contract

/** What the event editor submits. Dates and times are wall-clock values in `zone`. */
export interface EditorValues {
  /** Existing contract event id when editing. */
  eventId?: string;
  /**
   * The record as it was when the editor opened. Its revision is sent as
   * expectedRevision and the patch is computed against it, so a partner's change
   * made meanwhile is reported as a conflict instead of being overwritten.
   */
  base?: CalendarEvent;
  calendarId: CalendarId;
  title: string;
  allDay: boolean;
  date: LocalDate;
  start: LocalTime;
  end: LocalTime;
  location: string;
  notes: string;
  /** Work calendars (ISS-049): work or leave. Absent: work. Family events are always social. */
  kind?: WorkKind;
  /**
   * v0.3 leaveCoversWork (ISS-060): the owner confirms this all-day leave replaces work recorded
   * on those dates. Sent only for all-day leave on a work calendar; never inferred.
   */
  leaveCoversWork?: boolean;
}

/** The kinds the editor offers on a work calendar (imported shifts and rest days keep their own). */
export type WorkKind = 'work' | 'leave';

/** True when the editor's values describe all-day leave on a work calendar (the only place leaveCoversWork means something). */
export const isAllDayLeave = (v: Pick<EditorValues, 'calendarId' | 'kind' | 'allDay'>) => v.calendarId !== 'family' && v.kind === 'leave' && v.allDay;

type Timing = Pick<TimedEvent, 'timing' | 'start' | 'end' | 'zone'> | Pick<AllDayEvent, 'timing' | 'startDate' | 'endDate' | 'zone'>;

function dstMessage(time: string, reason: 'ambiguous' | 'nonexistent' | 'invalid'): string {
  if (reason === 'nonexistent') return `${time} doesn’t exist on this date because the clocks go forward. Choose a time after the change.`;
  if (reason === 'ambiguous') return `${time} happens twice on this date because the clocks go back. Choose a time outside the repeated hour.`;
  return 'Use 24-hour time, e.g. 09:30.';
}

export function timingFromEditor(v: EditorValues, zone: IanaZone, engine: UiEngine): Result<Timing> {
  if (v.allDay) return ok({ timing: 'all-day', startDate: v.date, endDate: addLocalDays(v.date, 1), zone });
  const s = timeToMinutes(v.start);
  const e = timeToMinutes(v.end);
  if (s === null || e === null) {
    return err('invalid', 'Check the times.', { issues: [{ path: s === null ? 'start' : 'end', message: 'Use 24-hour time, e.g. 09:30.' }] });
  }
  if (s === e) return err('invalid', 'End must follow start.', { issues: [{ path: 'end', message: 'End must follow start.' }] });
  const endDate = e < s ? addLocalDays(v.date, 1) : v.date; // earlier end time = overnight
  const start = engine.resolveLocalDateTime(v.date, v.start, zone, DEFAULT_DST_POLICY);
  if (!start.ok) return err('invalid', dstMessage(v.start, start.reason), { issues: [{ path: 'start', message: dstMessage(v.start, start.reason) }] });
  const end = engine.resolveLocalDateTime(endDate, v.end, zone, DEFAULT_DST_POLICY);
  if (!end.ok) return err('invalid', dstMessage(v.end, end.reason), { issues: [{ path: 'end', message: dstMessage(v.end, end.reason) }] });
  return ok({ timing: 'timed', start: start.instant, end: end.instant, zone });
}

const optional = (s: string): string | undefined => s.trim() || undefined;

export function draftFromEditor(v: EditorValues, index: HouseholdIndex, id: string, zone: IanaZone, engine: UiEngine): Result<EventDraft> {
  const timing = timingFromEditor(v, zone, engine);
  if (!timing.ok) return timing;
  const draft: Record<string, unknown> = {
    id,
    calendarId: index.calendarIds[v.calendarId],
    title: v.title.trim(),
    kind: v.calendarId === 'family' ? 'social' : (v.kind ?? 'work'),
    ...timing.value,
    source: { type: 'manual' },
  };
  if (isAllDayLeave(v) && v.leaveCoversWork) draft.leaveCoversWork = true;
  if (optional(v.location)) draft.location = optional(v.location);
  if (optional(v.notes)) draft.notes = optional(v.notes);
  return ok(draft as EventDraft);
}

const TIMING_KEYS = ['timing', 'start', 'end', 'startDate', 'endDate', 'zone'] as const;

/** Only the fields that changed. An empty patch means nothing to save. */
export function patchFromEditor(existing: CalendarEvent, v: EditorValues, zone: IanaZone, engine: UiEngine): Result<EventPatch> {
  const timing = timingFromEditor(v, zone, engine);
  if (!timing.ok) return timing;
  const patch: Record<string, unknown> = {};
  if (v.title.trim() !== existing.title) patch.title = v.title.trim();
  if (optional(v.location) !== existing.location) patch.location = optional(v.location);
  if (optional(v.notes) !== existing.notes) patch.notes = optional(v.notes);
  // Work or leave, only between those two (an imported shift or a rest day keeps its kind).
  if (v.kind && (existing.kind === 'work' || existing.kind === 'leave') && v.kind !== existing.kind) patch.kind = v.kind;
  const covers = isAllDayLeave({ ...v, kind: v.kind ?? (existing.kind === 'leave' ? 'leave' : 'work') }) && !!v.leaveCoversWork;
  if (covers !== !!existing.leaveCoversWork) patch.leaveCoversWork = covers ? true : null;
  const before = existing as unknown as Record<string, unknown>;
  const after = timing.value as unknown as Record<string, unknown>;
  if (TIMING_KEYS.some((k) => before[k] !== after[k])) Object.assign(patch, timing.value);
  return ok(patch as EventPatch);
}

/** A fresh draft with the same content (used to undo a delete: the contract has no restore operation, see ui-002). */
export function copyAsDraft(e: CalendarEvent, id: string): EventDraft {
  return { ...stripServerFields(e), id } as EventDraft;
}

/** Patch that puts back the fields `patch` changed, as they were in `before`. */
export function inversePatch(before: CalendarEvent, patch: EventPatch): EventPatch {
  const prior = before as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const keys = new Set(Object.keys(patch));
  if (TIMING_KEYS.some((k) => keys.has(k))) {
    for (const k of TIMING_KEYS) keys.add(k);
    keys.delete(before.timing === 'timed' ? 'startDate' : 'start');
    keys.delete(before.timing === 'timed' ? 'endDate' : 'end');
  }
  for (const k of keys) out[k] = prior[k];
  return out as EventPatch;
}
