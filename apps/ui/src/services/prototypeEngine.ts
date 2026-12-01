// Prototype calendar engine for the UI (Stream A). It implements the subset of the
// contract's CalendarEngine that the UI calls, with contract types only, so the
// lead can swap in @synclife/calendar-engine at integration (see services/engine.ts).
// The availability rules are the Phase 1 Together Time logic, unchanged:
// both partners' work plus shared family plans are subtracted from waking hours,
// on-site work gets travel buffers, night shifts get rest afterwards, and days
// after a partner's known rota are UNKNOWN, never free. Reasons are structured
// codes; the UI owns the wording (domain/together.ts).
import type {
  AvailabilityInput,
  BusyBlock,
  CalendarEngine,
  CalendarEvent,
  DayAvailability,
  FreeWindow,
  LocalDate,
  Occurrence,
  TimeWindow,
  WindowReason,
  WorkHours,
} from '@synclife/contracts';
import {
  addLocalDays,
  addLocalMonths,
  LENIENT_DST,
  localDateOf,
  localDaysBetween,
  localTimeOf,
  mondayOf,
  resolveWallClock,
  startOfLocalDay,
  toInstant,
  toMs,
  weekdayMon0,
} from '../domain/zoned';

/** The engine methods the UI depends on. */
export type UiEngine = Pick<CalendarEngine, 'resolveLocalDateTime' | 'expandEvents' | 'calculateAvailability' | 'calculateWorkHours'>;

const MS_MINUTE = 60_000;
const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
/** Safety cap on generated occurrences per series. */
const MAX_ITERATIONS = 5000;

function baseOccurrence(e: CalendarEvent): Omit<Occurrence, 'start' | 'end' | 'occurrenceDate' | 'allDay'> {
  const o: Omit<Occurrence, 'start' | 'end' | 'occurrenceDate' | 'allDay'> = {
    eventId: e.id,
    calendarId: e.calendarId,
    title: e.title,
    kind: e.kind,
    zone: e.zone,
  };
  if (e.recurrenceOf) o.seriesId = e.recurrenceOf.seriesId;
  if (e.breakMinutes !== undefined) o.breakMinutes = e.breakMinutes;
  if (e.shiftCode !== undefined) o.shiftCode = e.shiftCode;
  if (e.location !== undefined) o.location = e.location;
  return o;
}

function intersects(start: string, end: string, window: TimeWindow): boolean {
  const s = toMs(start);
  const e = toMs(end);
  const ws = toMs(window.start);
  const we = toMs(window.end);
  return s === e ? s >= ws && s < we : s < we && e > ws;
}

function single(e: CalendarEvent): Occurrence {
  if (e.timing === 'timed') {
    return { ...baseOccurrence(e), allDay: false, start: e.start, end: e.end, occurrenceDate: localDateOf(e.start, e.zone) };
  }
  return {
    ...baseOccurrence(e),
    allDay: true,
    start: startOfLocalDay(e.startDate, e.zone),
    end: startOfLocalDay(e.endDate, e.zone),
    occurrenceDate: e.startDate,
  };
}

/** Candidate local start dates of a series, in order. */
function* seriesDates(e: CalendarEvent, first: LocalDate): Generator<LocalDate> {
  const r = e.recurrence!;
  const interval = Math.max(1, r.interval);
  if (r.freq === 'daily') {
    for (let k = 0; ; k++) yield addLocalDays(first, k * interval);
  }
  if (r.freq === 'weekly') {
    const days = (r.byWeekday?.length ? r.byWeekday : [WEEKDAYS[weekdayMon0(first)]!]).map((d) => WEEKDAYS.indexOf(d)).sort((a, b) => a - b);
    const monday = mondayOf(first);
    for (let w = 0; ; w += interval) {
      for (const d of days) {
        const date = addLocalDays(monday, w * 7 + d);
        if (date >= first) yield date;
      }
    }
  }
  for (let k = 0; ; k++) {
    const date = addLocalMonths(first, k * interval * (r.freq === 'yearly' ? 12 : 1));
    if (date) yield date; // months without this day (e.g. 31 Feb) are skipped
    if (k > MAX_ITERATIONS) return;
  }
}

function expandSeries(e: CalendarEvent, window: TimeWindow): Occurrence[] {
  const r = e.recurrence!;
  const first = e.timing === 'timed' ? localDateOf(e.start, e.zone) : e.startDate;
  const time = e.timing === 'timed' ? localTimeOf(e.start, e.zone) : '00:00';
  const durationMs = e.timing === 'timed' ? toMs(e.end) - toMs(e.start) : 0;
  const spanDays = e.timing === 'all-day' ? localDaysBetween(e.startDate, e.endDate) : 0;
  const exceptions = new Set(r.exceptions ?? []);
  const out: Occurrence[] = [];
  let produced = 0;
  let iterations = 0;
  for (const date of seriesDates(e, first)) {
    if (++iterations > MAX_ITERATIONS) break;
    if (r.until && date > r.until) break;
    if (r.count !== undefined && produced >= r.count) break;
    produced++;
    const startRes = resolveWallClock(date, time, e.zone, LENIENT_DST);
    if (!startRes.ok) continue;
    const start = startRes.instant;
    if (toMs(start) >= toMs(window.end)) break;
    if (exceptions.has(date)) continue;
    const end = e.timing === 'timed' ? toInstant(toMs(start) + durationMs) : startOfLocalDay(addLocalDays(date, spanDays), e.zone);
    if (!intersects(start, end, window)) continue;
    out.push({ ...baseOccurrence(e), seriesId: e.id, allDay: e.timing === 'all-day', start, end, occurrenceDate: date });
  }
  return out;
}

export const expandEvents: UiEngine['expandEvents'] = (events, window) => {
  const out: Occurrence[] = [];
  for (const e of events) {
    if (e.deletedAt) continue;
    if (e.recurrence) out.push(...expandSeries(e, window));
    else {
      const o = single(e);
      if (intersects(o.start, o.end, window)) out.push(o);
    }
  }
  return out.sort((a, b) => toMs(a.start) - toMs(b.start) || toMs(a.end) - toMs(b.end));
};

export const resolveLocalDateTime: UiEngine['resolveLocalDateTime'] = resolveWallClock;

interface Block {
  start: number;
  end: number;
  userId: string | null;
  eventId: string;
  calendarId: string;
  travel: number;
  rest: number;
}

function needsTravel(o: Occurrence, exempt: RegExp | null): boolean {
  if (o.kind === 'shift') return true;
  if (o.kind === 'work') return !(exempt && exempt.test(o.location ?? ''));
  return false;
}

function isOvernight(o: Occurrence): boolean {
  return localDateOf(o.start, o.zone) !== localDateOf(o.end, o.zone) && localTimeOf(o.end, o.zone) !== '00:00';
}

function exemptPattern(source: string | undefined): RegExp | null {
  if (!source) return null;
  try {
    return new RegExp(source, 'i');
  } catch {
    return null;
  }
}

export const calculateAvailability: UiEngine['calculateAvailability'] = (input: AvailabilityInput) => {
  const { range, zone, rules } = input;
  const calendars = new Map(input.calendars.map((c) => [c.id, c]));
  const exempt = exemptPattern(rules.travelExemptPattern);

  const blocks: Block[] = [];
  for (const o of input.occurrences) {
    if (o.allDay) continue; // all-day markers (birthdays, leave) do not block time
    const cal = calendars.get(o.calendarId);
    if (!cal) continue;
    if (cal.kind === 'family') {
      blocks.push({ start: toMs(o.start), end: toMs(o.end), userId: null, eventId: o.eventId, calendarId: o.calendarId, travel: 0, rest: 0 });
      continue;
    }
    const travel = needsTravel(o, exempt) ? rules.travelMinutes : 0;
    const rest = o.kind === 'shift' && isOvernight(o) ? rules.restAfterNightMinutes : 0;
    blocks.push({
      start: toMs(o.start) - travel * MS_MINUTE,
      end: toMs(o.end) + (travel + rest) * MS_MINUTE,
      userId: cal.ownerId,
      eventId: o.eventId,
      calendarId: o.calendarId,
      travel,
      rest,
    });
  }
  blocks.sort((a, b) => a.start - b.start || a.end - b.end);

  const days: DayAvailability[] = [];
  for (let date = range.startDate; date < range.endDate; date = addLocalDays(date, 1)) {
    const unknownFor = input.coverage.filter((c) => c.knownUntil !== null && date > c.knownUntil).map((c) => c.userId);
    const wakeStart = resolveWallClock(date, rules.wakeStart, zone, LENIENT_DST);
    const wakeEnd = resolveWallClock(date, rules.wakeEnd, zone, LENIENT_DST);
    if (!wakeStart.ok || !wakeEnd.ok) continue;
    const ws = toMs(wakeStart.instant);
    const we = toMs(wakeEnd.instant);
    const dayBlocks = blocks.filter((b) => b.start < we && b.end > ws);
    const busy: BusyBlock[] = dayBlocks.map((b) => ({
      start: toInstant(b.start),
      end: toInstant(b.end),
      userId: b.userId,
      eventId: b.eventId,
      calendarId: b.calendarId,
    }));
    if (unknownFor.length > 0) {
      days.push({ date, status: 'unknown', unknownFor, windows: [], busy, totalFreeMinutes: 0 });
      continue;
    }
    const windows: FreeWindow[] = [];
    let cursor = ws;
    let cursorReason: WindowReason = { code: 'wake-start', at: rules.wakeStart };
    const push = (end: number, endReason: WindowReason) => {
      const minutes = Math.round((end - cursor) / MS_MINUTE);
      if (minutes >= rules.minWindowMinutes) {
        windows.push({ start: toInstant(cursor), end: toInstant(end), minutes, startReason: cursorReason, endReason });
      }
    };
    for (const b of dayBlocks) {
      if (b.start > cursor) {
        push(Math.min(b.start, we), { code: 'event-starts', eventId: b.eventId, calendarId: b.calendarId, userId: b.userId, travelMinutes: b.travel });
      }
      if (b.end > cursor) {
        cursor = b.end;
        cursorReason = { code: 'event-ends', eventId: b.eventId, calendarId: b.calendarId, userId: b.userId, travelMinutes: b.travel, restMinutes: b.rest };
      }
      if (cursor >= we) break;
    }
    if (cursor < we) push(we, { code: 'wake-end', at: rules.wakeEnd });
    const totalFreeMinutes = windows.reduce((sum, w) => sum + w.minutes, 0);
    const status = totalFreeMinutes >= 180 ? 'good' : totalFreeMinutes > 0 ? 'limited' : 'none';
    days.push({ date, status, unknownFor, windows, busy, totalFreeMinutes });
  }
  return days;
};

/** Work and shift occurrences starting inside the window; meetings inside the working day are not double counted. */
export const calculateWorkHours: UiEngine['calculateWorkHours'] = (occurrences, calendarId, window): WorkHours => {
  const ws = toMs(window.start);
  const we = toMs(window.end);
  let count = 0;
  let totalMinutes = 0;
  let breakMinutes = 0;
  for (const o of occurrences) {
    if (o.calendarId !== calendarId || o.allDay || (o.kind !== 'work' && o.kind !== 'shift')) continue;
    const s = toMs(o.start);
    if (s < ws || s >= we) continue;
    count++;
    totalMinutes += Math.round((toMs(o.end) - s) / MS_MINUTE);
    breakMinutes += o.breakMinutes ?? 0;
  }
  return { calendarId, count, totalMinutes, breakMinutes, workedMinutes: totalMinutes - breakMinutes };
};

export const prototypeEngine: UiEngine = {
  resolveLocalDateTime,
  expandEvents,
  calculateAvailability,
  calculateWorkHours,
};
