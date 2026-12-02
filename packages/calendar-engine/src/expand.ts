// expandEvents: events (single or recurring) -> occurrences intersecting a window.
import type { AllDayEvent, CalendarEvent, EventId, ExpandOptions, ExpansionResult, Occurrence, TimeWindow } from '@synclife/contracts';
import { MS_DAY, dayOfWall, formatInstant, formatLocalDate, parseInstant, parseLocalDate, timeOfWall, wallAtDay } from './civil';
import { ruleDays, toRuleSpec } from './recurrence';
import { leaveCoversWork } from './leaveFlag';
import { isKnownZone, toWall, wallToInstantCompatible } from './tz';

/**
 * Per series, per call: occurrences beyond this are not emitted (guard for huge
 * windows). It is also the ceiling for `ExpandOptions.maxPerSeries`.
 */
export const MAX_OCCURRENCES_PER_SERIES = 20_000;

interface Span {
  start: number;
  end: number;
}

function intersects(o: Span, ws: number, we: number): boolean {
  if (o.end === o.start) return o.start >= ws && o.start < we;
  return o.start < we && o.end > ws;
}

const isDeleted = (e: CalendarEvent): boolean => e.deletedAt !== undefined && e.deletedAt !== null && e.deletedAt !== '';

function occurrence(e: CalendarEvent, span: Span, day: number, seriesId: string | undefined): Occurrence {
  const o: Occurrence = {
    eventId: e.id,
    calendarId: e.calendarId,
    title: e.title,
    kind: e.kind,
    allDay: e.timing === 'all-day',
    start: formatInstant(span.start),
    end: formatInstant(span.end),
    zone: e.zone,
    occurrenceDate: formatLocalDate(day),
  };
  if (seriesId !== undefined) o.seriesId = seriesId;
  if (e.breakMinutes !== undefined) o.breakMinutes = e.breakMinutes;
  if (e.shiftCode !== undefined) o.shiftCode = e.shiftCode;
  if (e.location !== undefined) o.location = e.location;
  // v0.3 (ISS-060): copied only when true, so other occurrences are unchanged.
  if (leaveCoversWork(e)) (o as Occurrence & { leaveCoversWork?: boolean }).leaveCoversWork = true;
  return o;
}

/** First instance (as stored) of a timed or all-day event, or null when malformed. */
function baseInstance(e: CalendarEvent): { span: Span; day: number } | null {
  if (e.timing === 'timed') {
    const start = parseInstant(e.start);
    const end = parseInstant(e.end);
    if (start === null || end === null || end < start) return null;
    return { span: { start, end }, day: dayOfWall(toWall(e.zone, start)) };
  }
  if (e.timing === 'all-day') {
    const sd = parseLocalDate(e.startDate);
    const ed = parseLocalDate(e.endDate);
    if (sd === null || ed === null || ed <= sd) return null;
    return { span: allDaySpan(e.zone, sd, ed - sd), day: sd };
  }
  return null;
}

/** All-day instances run from local midnight to local midnight (23/25 h on DST days). */
function allDaySpan(zone: string, day: number, days: number): Span {
  return { start: wallToInstantCompatible(zone, wallAtDay(day)), end: wallToInstantCompatible(zone, wallAtDay(day + days)) };
}

/**
 * Expands events into occurrences that intersect the half-open window
 * [window.start, window.end). Pure and deterministic.
 *
 * - Tombstones (`deletedAt`) are skipped. A deleted series also hides its moved
 *   occurrences (events whose `recurrenceOf.seriesId` is that series).
 * - Recurring events keep their local wall-clock start and end times in the event
 *   zone across DST (nominal duration). Generated times that fall in a DST gap
 *   move forward by the gap; ambiguous times use the earlier instant (RFC 5545).
 *   The first instance uses the stored instants unchanged.
 * - Exceptions cancel instances by local start date. A live event with
 *   `recurrenceOf` replaces the series instance on `originalStartDate` even if the
 *   series forgot to list it as an exception (no duplicates).
 * - All-day occurrences run between local midnights in the event zone.
 * - Malformed events (unknown zone, unparsable or reversed times) are skipped;
 *   use validateEvent at write time. An unusable recurrence degrades to the
 *   single first instance.
 * - Output is sorted by start, end, eventId.
 * - At most MAX_OCCURRENCES_PER_SERIES occurrences per series; use
 *   expandEventsDetailed to learn which series were cut short.
 * Throws RangeError when the window instants are malformed.
 */
export function expandEvents(events: CalendarEvent[], window: TimeWindow): Occurrence[] {
  return expandEventsDetailed(events, window).occurrences;
}

/**
 * expandEvents with a per-series cap and truncation report (contract v0.2, engine-001).
 * - `options.maxPerSeries` (integer >= 1) caps the occurrences emitted per series in
 *   this call; it defaults to, and is never allowed above, MAX_OCCURRENCES_PER_SERIES.
 * - `truncated` lists (in input order, once each) the series that had at least one
 *   more occurrence intersecting the window than the cap allowed. A series with
 *   exactly `maxPerSeries` occurrences in the window is not truncated.
 * - Single events and moved occurrences (`recurrenceOf`) are never capped.
 * Throws RangeError when the window is malformed or `maxPerSeries` is not a positive integer.
 */
export function expandEventsDetailed(events: CalendarEvent[], window: TimeWindow, options?: ExpandOptions): ExpansionResult {
  const ws = parseInstant(window?.start);
  const we = parseInstant(window?.end);
  if (ws === null || we === null) throw new RangeError('expandEvents: window.start and window.end must be ISO 8601 UTC instants');
  const requested = options?.maxPerSeries;
  if (requested !== undefined && (!Number.isInteger(requested) || requested < 1)) {
    throw new RangeError('expandEventsDetailed: maxPerSeries must be a whole number >= 1');
  }
  const cap = Math.min(requested ?? MAX_OCCURRENCES_PER_SERIES, MAX_OCCURRENCES_PER_SERIES);
  if (we <= ws) return { occurrences: [], truncated: [] };

  const deletedIds = new Set<string>();
  const overrides = new Map<string, Set<number>>();
  for (const e of events) {
    if (isDeleted(e)) {
      deletedIds.add(e.id);
      continue;
    }
    const link = e.recurrenceOf;
    const day = link ? parseLocalDate(link.originalStartDate) : null;
    if (link && day !== null) {
      let set = overrides.get(link.seriesId);
      if (!set) overrides.set(link.seriesId, (set = new Set()));
      set.add(day);
    }
  }

  const out: Keyed[] = [];
  const truncated = new Set<EventId>();
  for (const e of events) {
    if (isDeleted(e) || !isKnownZone(e.zone)) continue;
    const base = baseInstance(e);
    if (!base) continue;
    if (e.recurrenceOf) {
      if (deletedIds.has(e.recurrenceOf.seriesId)) continue;
      if (intersects(base.span, ws, we)) out.push(keyed(occurrence(e, base.span, base.day, e.recurrenceOf.seriesId), base.span));
      continue;
    }
    const spec = e.recurrence ? toRuleSpec(e.recurrence, base.day) : null;
    if (!spec) {
      if (intersects(base.span, ws, we)) out.push(keyed(occurrence(e, base.span, base.day, undefined), base.span));
      continue;
    }
    if (expandSeries(e, base, spec, overrides.get(e.id), ws, we, cap, out)) truncated.add(e.id);
  }

  return { occurrences: out.sort(compareKeyed).map((k) => k.o), truncated: [...truncated] };
}

function expandSeries(
  e: CalendarEvent,
  base: { span: Span; day: number },
  spec: NonNullable<ReturnType<typeof toRuleSpec>>,
  moved: Set<number> | undefined,
  ws: number,
  we: number,
  cap: number,
  out: Keyed[],
): boolean {
  const zone = e.zone;
  const excluded = new Set<number>();
  const exceptions: unknown = e.recurrence?.exceptions;
  if (Array.isArray(exceptions)) {
    for (const x of exceptions) {
      const d = parseLocalDate(x);
      if (d !== null) excluded.add(d);
    }
  }
  for (const d of moved ?? []) excluded.add(d);

  let instance: (day: number) => Span;
  let spanDays: number;
  if (e.timing === 'timed') {
    const startWall = toWall(zone, base.span.start);
    const endWall = toWall(zone, base.span.end);
    const startTod = timeOfWall(startWall);
    const endTod = timeOfWall(endWall);
    const endDayDelta = dayOfWall(endWall) - base.day;
    const elapsed = base.span.end - base.span.start;
    spanDays = Math.ceil(elapsed / MS_DAY) + 1;
    instance = (day) => {
      if (day === base.day) return base.span;
      const start = wallToInstantCompatible(zone, wallAtDay(day) + startTod);
      let end = wallToInstantCompatible(zone, wallAtDay(day + endDayDelta) + endTod);
      // A DST shift can only squeeze a very short event to nothing; keep its real length then.
      if (end < start || (end === start && elapsed > 0)) end = start + elapsed;
      return { start, end };
    };
  } else {
    const a = e as AllDayEvent;
    const days = (parseLocalDate(a.endDate) ?? base.day + 1) - base.day;
    spanDays = days;
    instance = (day) => (day === base.day ? base.span : allDaySpan(zone, day, days));
  }

  const fromDay = dayOfWall(toWall(zone, ws)) - spanDays - 1;
  const toDay = dayOfWall(toWall(zone, we)) + 1;
  let emitted = 0;
  for (const day of ruleDays(spec, fromDay, toDay)) {
    if (excluded.has(day)) continue;
    const span = instance(day);
    if (span.start >= we) break;
    if (!intersects(span, ws, we)) continue;
    if (emitted >= cap) return true;
    out.push(keyed(occurrence(e, span, day, e.id), span));
    emitted++;
  }
  return false;
}

interface Keyed {
  o: Occurrence;
  s: number;
  e: number;
}

const keyed = (o: Occurrence, span: Span): Keyed => ({ o, s: span.start, e: span.end });

function compareKeyed(a: Keyed, b: Keyed): number {
  if (a.s !== b.s) return a.s - b.s;
  if (a.e !== b.e) return a.e - b.e;
  const ai = a.o.eventId;
  const bi = b.o.eventId;
  return ai < bi ? -1 : ai > bi ? 1 : 0;
}
