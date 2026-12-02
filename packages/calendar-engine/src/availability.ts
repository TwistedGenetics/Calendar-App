// calculateAvailability (Together Time): free windows per local day.
// Ported from the Phase 1 prototype (apps/ui/src/domain/together.ts) onto UTC
// instants, IANA zones and structured reasons. Sprint 3 (ISS-043): timed
// absences count as free only inside confirmed coverage, and only where they
// overlap the absent person's own work. Sprint 4 (ISS-060): an all-day leave
// frees work only when the owner confirmed it (`leaveCoversWork: true`).
import type { AbsenceEffect, AvailabilityInput, BusyBlock, Calendar, CalendarId, DayAvailability, FreeWindow, Occurrence, UserId, WindowReason } from '@synclife/contracts';
import { MS_MINUTE, dayOfWall, formatInstant, formatLocalDate, parseLocalDate, parseLocalTime, wallAtDay } from './civil';
import { type Interval, intersectIntervals, mergeIntervals, subtractIntervals } from './intervals';
import { ABSENCE_KINDS, WORK_KINDS } from './kinds';
import { leaveCoversWork } from './leaveFlag';
import { isKnownZone, toWall, wallToInstantCompatible } from './tz';

/** Longest range accepted in one call (about ten years). */
export const MAX_AVAILABILITY_DAYS = 3660;
/** A day with at least this many free minutes is `good`. */
export const GOOD_DAY_MINUTES = 180;

interface Block {
  start: number;
  end: number;
  busy: BusyBlock;
  startsReason: WindowReason;
  endsReason: WindowReason;
}

/**
 * For each local date in [range.startDate, range.endDate) in `zone`:
 * 1. Waking hours [wakeStart, wakeEnd) are resolved in `zone` (a gap time moves
 *    forward, an ambiguous time takes the earlier instant). wakeEnd <= wakeStart
 *    means wakeEnd is on the next day.
 * 2. Coverage: a partner's rota is confirmed up to local midnight at the end of
 *    their `knownUntil` (always, for null) and unknown from then on. A
 *    work-calendar owner with no coverage entry (or an unparsable one) is never
 *    confirmed. A day whose waking hours reach into anyone's unknown period is
 *    `unknown` for them: no windows, never free, whatever else it contains. Busy
 *    blocks are still listed.
 * 3. Busy time. Only timed occurrences on calendars in `calendars` count;
 *    all-day occurrences (including rota day markers) never block and, except
 *    for confirmed leave (below), never free.
 *    - An explicit absence is a timed `rest` or `leave` (ABSENCE_KINDS) on a work
 *      calendar. Its part inside the owner's confirmed coverage never blocks and
 *      removes its overlap from `shift`/`work` occurrences on the SAME calendar
 *      (nothing else: other kinds, other calendars, family plans and the
 *      partner's work stay busy). Its part outside confirmed coverage is an
 *      ordinary busy event. Overlapping absences act as their union.
 *    - `shift`/`work` occurrences on work calendars (WORK_KINDS) keep what the
 *      absences leave. Each remaining piece gets `travelMinutes` before and after
 *      unless the location matches `travelExemptPattern` (case-insensitive; an
 *      invalid pattern exempts nothing), and `restAfterNightMinutes` after when
 *      the piece ends on a later local day (in `zone`) than the occurrence began.
 *      An occurrence with no piece left has no buffers at all.
 *    - Every other timed occurrence (family plans, meetings, a `holiday` or
 *      `other` event coded "AL", `rest`/`leave` on the family calendar) is busy as
 *      it stands, with no buffers.
 *    - Exception to "all-day never frees" (v0.3, ISS-060): an all-day `leave` on a
 *      work calendar with `leaveCoversWork: true` replaces every `shift`/`work`
 *      occurrence on the same calendar recorded on (starting on, in its own zone)
 *      one of the leave's dates (in the leave's zone) that the owner's coverage
 *      confirms (date <= knownUntil). Replaced work is removed whole, with its
 *      travel and rest; work recorded on other dates keeps all its buffers.
 *    - v0.3 reasons: a boundary that is not the occurrence's own start/end (cut
 *      by an absence, or an absence's busy part starting at a coverage cut-off)
 *      carries `eventTime` (before buffers) and, when an absence made it,
 *      `absenceEventId`. Other reasons are exactly as in v0.2.
 * 4. Busy blocks (buffers included) are subtracted from waking hours; free
 *    windows shorter than `minWindowMinutes` are dropped. Status: good (>= 180
 *    free minutes), limited (> 0) or none.
 * 5. `wake` gives the waking window of every day (unknown days included) as
 *    instants, so the UI can draw it on DST days without resolving times again.
 * Durations are elapsed minutes, so DST days are handled correctly.
 * Throws RangeError for an unknown zone, malformed dates/times, negative
 * minutes or a range longer than MAX_AVAILABILITY_DAYS.
 */
export function calculateAvailability(input: AvailabilityInput): DayAvailability[] {
  const { zone, rules } = input;
  const checked = checkInput(input, 'calculateAvailability');
  if (checked === null) return [];
  const { firstDay, endDay, wakeStartMin, wakeEndMin } = checked;

  const coverage = coverageOf(input);
  const cuts = coverage.cuts;
  const { blocks } = analyse(input, coverage);

  const days: DayAvailability[] = [];
  for (let d = firstDay; d < endDay; d++) {
    const wakeStart = wallToInstantCompatible(zone, wallAtDay(d) + wakeStartMin * MS_MINUTE);
    const wakeEnd = wallToInstantCompatible(zone, wallAtDay(wakeEndMin > wakeStartMin ? d : d + 1) + wakeEndMin * MS_MINUTE);
    const unknownFor: UserId[] = [];
    for (const [userId, cut] of cuts) if (wakeEnd > cut) unknownFor.push(userId);
    const dayBlocks = blocks.filter((b) => b.start < wakeEnd && b.end > wakeStart);
    const busy = dayBlocks.map((b) => ({ ...b.busy }));
    const date = formatLocalDate(d);
    const wake = { start: formatInstant(wakeStart), end: formatInstant(wakeEnd) };

    if (unknownFor.length > 0) {
      days.push({ date, wake, status: 'unknown', unknownFor, windows: [], busy, totalFreeMinutes: 0 });
      continue;
    }

    const windows: FreeWindow[] = [];
    let cursor = wakeStart;
    let cursorReason: WindowReason = { code: 'wake-start', at: rules.wakeStart };
    const push = (end: number, endReason: WindowReason) => {
      const minutes = (end - cursor) / MS_MINUTE;
      if (minutes > 0 && minutes >= rules.minWindowMinutes) {
        windows.push({ start: formatInstant(cursor), end: formatInstant(end), minutes, startReason: cursorReason, endReason });
      }
    };
    for (const b of dayBlocks) {
      if (b.start > cursor) push(Math.min(b.start, wakeEnd), b.startsReason);
      if (b.end > cursor) {
        cursor = b.end;
        cursorReason = b.endsReason;
      }
      if (cursor >= wakeEnd) break;
    }
    if (cursor < wakeEnd) push(wakeEnd, { code: 'wake-end', at: rules.wakeEnd });

    const totalFreeMinutes = windows.reduce((sum, w) => sum + w.minutes, 0);
    const status = totalFreeMinutes >= GOOD_DAY_MINUTES ? 'good' : totalFreeMinutes > 0 ? 'limited' : 'none';
    days.push({ date, wake, status, unknownFor, windows, busy, totalFreeMinutes });
  }
  return days;
}

interface Checked {
  firstDay: number;
  endDay: number;
  wakeStartMin: number;
  wakeEndMin: number;
}

/**
 * Validates `input` in the order calculateAvailability always has. Returns null
 * for an empty range (rules are then not inspected), unless `alwaysRules`.
 */
function checkInput(input: AvailabilityInput, fn: string, alwaysRules = false): Checked | null {
  const { range, zone, rules } = input;
  if (!isKnownZone(zone)) throw new RangeError(`${fn}: unknown time zone ${String(zone)}`);
  const firstDay = parseLocalDate(range?.startDate);
  const endDay = parseLocalDate(range?.endDate);
  if (firstDay === null || endDay === null) throw new RangeError(`${fn}: range dates must be YYYY-MM-DD`);
  if (endDay <= firstDay && !alwaysRules) return null;
  if (endDay - firstDay > MAX_AVAILABILITY_DAYS) throw new RangeError(`${fn}: range longer than ${MAX_AVAILABILITY_DAYS} days`);
  const wakeStartMin = parseLocalTime(rules?.wakeStart);
  const wakeEndMin = parseLocalTime(rules?.wakeEnd);
  if (wakeStartMin === null || wakeEndMin === null) throw new RangeError(`${fn}: wakeStart and wakeEnd must be HH:mm`);
  for (const k of ['travelMinutes', 'restAfterNightMinutes', 'minWindowMinutes'] as const) {
    const v = rules[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new RangeError(`${fn}: rules.${k} must be a non-negative number`);
  }
  return endDay <= firstDay ? null : { firstDay, endDay, wakeStartMin, wakeEndMin };
}

/**
 * userId -> last confirmed epoch day (null = always known, -Infinity = never known).
 * Duplicate entries keep the most conservative (earliest) date.
 */
function coverageMap(coverage: AvailabilityInput['coverage'], calendars: Calendar[]): Map<UserId, number | null> {
  const map = new Map<UserId, number | null>();
  for (const c of coverage) {
    const last = c.knownUntil === null ? null : (parseLocalDate(c.knownUntil) ?? Number.NEGATIVE_INFINITY);
    const prev = map.get(c.userId);
    if (prev === undefined || prev === null) map.set(c.userId, last);
    else if (last !== null) map.set(c.userId, Math.min(prev, last));
  }
  for (const cal of calendars) {
    if (cal.kind === 'work' && !map.has(cal.ownerId)) map.set(cal.ownerId, Number.NEGATIVE_INFINITY);
  }
  return map;
}

/**
 * Coverage per partner, from `coverageMap`:
 * - `cuts`: userId -> the instant from which that partner's rota is UNKNOWN: local
 *   midnight (in `zone`) at the end of `knownUntil`; +Infinity when always known;
 *   -Infinity when never known. Order: coverage entries, then work-calendar owners
 *   without one (the order of `unknownFor`).
 * - `lastDays`: userId -> last confirmed epoch day (null = always), for date-based
 *   rules (all-day leave).
 */
interface Coverage {
  cuts: Map<UserId, number>;
  lastDays: Map<UserId, number | null>;
}

function coverageOf(input: AvailabilityInput): Coverage {
  const lastDays = coverageMap(input.coverage ?? [], input.calendars ?? []);
  const cuts = new Map<UserId, number>();
  for (const [userId, last] of lastDays) {
    const cut = last === null ? Number.POSITIVE_INFINITY : last === Number.NEGATIVE_INFINITY ? last : wallToInstantCompatible(input.zone, wallAtDay(last + 1));
    cuts.set(userId, cut);
  }
  return { cuts, lastDays };
}

interface Timed {
  o: Occurrence;
  cal: Calendar;
  s: number;
  e: number;
}

interface Absence extends Timed {
  ownerId: UserId;
  /** false: timed rest/leave. true: all-day leave with leaveCoversWork (ISS-060). */
  allDay: boolean;
  /** Part inside the owner's confirmed coverage (null when none). */
  trusted: Interval | null;
  /** All-day only: the confirmed local dates (epoch days, in the leave's own zone). */
  days: Set<number>;
}

/** A trusted timed absence interval, with the event it came from. */
interface Cut extends Interval {
  eventId: string;
}

interface Analysis {
  blocks: Block[];
  absences: Absence[];
  works: Timed[];
  /** Local start date of each work occurrence (epoch day, in its own zone). */
  workDay: Map<Timed, number>;
}

/** Reason extras for a boundary that is not the occurrence's own (v0.3 eventTime / absenceEventId). */
type Extra = { eventTime?: string; absenceEventId?: string };

function plainBlock(t: Timed, start: number, end: number, travel: number, rest: number, startExtra: Extra = {}, endExtra: Extra = {}): Block {
  const { o, cal } = t;
  const userId = cal.kind === 'work' ? cal.ownerId : null;
  return {
    start,
    end,
    busy: { start: formatInstant(start), end: formatInstant(end), userId, eventId: o.eventId, calendarId: o.calendarId },
    startsReason: { code: 'event-starts', eventId: o.eventId, calendarId: o.calendarId, userId, travelMinutes: travel, ...startExtra },
    endsReason: { code: 'event-ends', eventId: o.eventId, calendarId: o.calendarId, userId, travelMinutes: travel, restMinutes: rest, ...endExtra },
  };
}

const extra = (t: number, by: Cut | undefined): Extra => (by ? { eventTime: formatInstant(t), absenceEventId: by.eventId } : { eventTime: formatInstant(t) });
const zoneOf = (o: Occurrence, fallback: string): string => (isKnownZone(o.zone) ? o.zone : fallback);
const byEventId = (a: Cut, b: Cut) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0);

/** Classifies occurrences and builds busy blocks (see calculateAvailability, step 3). */
function analyse(input: AvailabilityInput, coverage: Coverage): Analysis {
  const { zone, rules } = input;
  const { cuts, lastDays } = coverage;
  const byId = new Map((input.calendars ?? []).map((c) => [c.id, c]));
  let exempt: RegExp | null = null;
  if (rules.travelExemptPattern) {
    try {
      exempt = new RegExp(rules.travelExemptPattern, 'i');
    } catch {
      exempt = null;
    }
  }
  const seen = new Set<string>();
  const blocks: Block[] = [];
  const absences: Absence[] = [];
  const works: Timed[] = [];
  const cutsByCal = new Map<CalendarId, Cut[]>();
  /** calendarId -> confirmed leave dates whose recorded work is replaced (ISS-060). */
  const leaveDaysByCal = new Map<CalendarId, Set<number>>();

  for (const o of input.occurrences ?? []) {
    const cal = byId.get(o.calendarId);
    if (!cal) continue;
    // All-day occurrences never block. Only a confirmed all-day leave on a work calendar frees work.
    if (o.allDay && !(cal.kind === 'work' && o.kind === 'leave' && leaveCoversWork(o))) continue;
    const s = Date.parse(o.start);
    const e = Date.parse(o.end);
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue;
    const key = `${o.eventId}|${s}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const t: Timed = { o, cal, s, e };

    if (o.allDay && cal.kind === 'work') {
      // Its dates are the event's own local dates; each must be confirmed for the owner.
      const lz = zoneOf(o, zone);
      const first = dayOfWall(toWall(lz, s));
      const last = dayOfWall(toWall(lz, e - 1));
      const confirmedLast = lastDays.get(cal.ownerId);
      const upTo = confirmedLast === undefined ? Number.NEGATIVE_INFINITY : confirmedLast === null ? last : Math.min(last, confirmedLast);
      const days = new Set<number>();
      for (let d = first; d <= upTo; d++) days.add(d);
      const trusted = days.size > 0 ? { start: s, end: upTo >= last ? e : wallToInstantCompatible(lz, wallAtDay(upTo + 1)) } : null;
      absences.push({ ...t, ownerId: cal.ownerId, allDay: true, trusted, days });
      const set = leaveDaysByCal.get(cal.id) ?? new Set<number>();
      for (const d of days) set.add(d);
      leaveDaysByCal.set(cal.id, set);
      continue;
    }
    if (cal.kind === 'work' && ABSENCE_KINDS.has(o.kind)) {
      const cut = cuts.get(cal.ownerId) ?? Number.NEGATIVE_INFINITY;
      const trusted = s < cut ? { start: s, end: Math.min(e, cut) } : null;
      absences.push({ ...t, ownerId: cal.ownerId, allDay: false, trusted, days: new Set() });
      if (trusted) {
        const list = cutsByCal.get(cal.id) ?? [];
        list.push({ ...trusted, eventId: o.eventId });
        cutsByCal.set(cal.id, list);
      }
      // Outside confirmed coverage an absence is an ordinary event: busy, no buffers.
      if (e > cut) blocks.push(plainBlock(t, Math.max(s, cut), e, 0, 0, s < cut ? { eventTime: formatInstant(cut) } : {}));
      continue;
    }
    if (cal.kind === 'work' && WORK_KINDS.has(o.kind)) {
      works.push(t);
      continue;
    }
    blocks.push(plainBlock(t, s, e, 0, 0));
  }

  // calendarId -> sorted, disjoint union of trusted timed absence time on that calendar.
  const freeing = new Map<CalendarId, Interval[]>();
  for (const [id, list] of cutsByCal) freeing.set(id, mergeIntervals(list));
  // The absence that made a boundary: the trusted interval starting (for a piece end) or
  // ending (for a piece start) there; ties go to the smallest event id.
  const startingAt = (cal: CalendarId, t: number) => (cutsByCal.get(cal) ?? []).filter((c) => c.start === t).sort(byEventId)[0];
  const endingAt = (cal: CalendarId, t: number) => (cutsByCal.get(cal) ?? []).filter((c) => c.end === t).sort(byEventId)[0];

  const workDay = new Map<Timed, number>();
  for (const w of works) {
    const day = dayOfWall(toWall(zoneOf(w.o, zone), w.s));
    workDay.set(w, day);
    // Recorded on a confirmed date of a confirmed all-day leave: replaced whole, no buffers.
    if (leaveDaysByCal.get(w.cal.id)?.has(day)) continue;
    const travel = !(exempt && typeof w.o.location === 'string' && exempt.test(w.o.location)) ? rules.travelMinutes : 0;
    const startDay = dayOfWall(toWall(zone, w.s));
    for (const piece of subtractIntervals(w.s, w.e, freeing.get(w.cal.id) ?? [])) {
      const rest = dayOfWall(toWall(zone, piece.end - 1)) > startDay ? rules.restAfterNightMinutes : 0;
      const startExtra = piece.start === w.s ? {} : extra(piece.start, endingAt(w.cal.id, piece.start));
      const endExtra = piece.end === w.e ? {} : extra(piece.end, startingAt(w.cal.id, piece.end));
      blocks.push(plainBlock(w, piece.start - travel * MS_MINUTE, piece.end + (travel + rest) * MS_MINUTE, travel, rest, startExtra, endExtra));
    }
  }

  blocks.sort((a, b) => a.start - b.start || a.end - b.end || (a.busy.eventId < b.busy.eventId ? -1 : a.busy.eventId > b.busy.eventId ? 1 : 0));
  return { blocks, absences, works, workDay };
}

/**
 * Companion to calculateAvailability (CalendarEngineV3, engine-004): lists every
 * explicit absence in `input.occurrences`, deduplicated like calculateAvailability,
 * in input order, with what it frees:
 * - timed `rest`/`leave` on a work calendar (`allDay: false`): `freed` is its overlap
 *   with each `shift`/`work` occurrence on the same calendar, before buffers;
 * - all-day `leave` with `leaveCoversWork: true` on a work calendar (`allDay: true`):
 *   `freed` lists each whole `shift`/`work` occurrence on the same calendar recorded on
 *   one of its confirmed dates.
 * Lets the UI say "free because Jamie is on leave" and "leave not counted: Sam's rota
 * isn't confirmed". Ambiguous events (kind `other` coded "AL", leave on the family
 * calendar, unconfirmed all-day leave) are not absences that free work and are not listed.
 * Throws RangeError for the same malformed input as calculateAvailability.
 */
export function explainAbsences(input: AvailabilityInput): AbsenceEffect[] {
  checkInput(input, 'explainAbsences', true);
  const { absences, works, workDay } = analyse(input, coverageOf(input));
  const worksByCal = new Map<CalendarId, Timed[]>();
  for (const w of works) {
    const list = worksByCal.get(w.cal.id) ?? [];
    list.push(w);
    worksByCal.set(w.cal.id, list);
  }
  return absences.map((a) => {
    const freed: AbsenceEffect['freed'] = [];
    if (a.trusted) {
      for (const w of worksByCal.get(a.cal.id) ?? []) {
        const spans = a.allDay ? (a.days.has(workDay.get(w)!) ? [{ start: w.s, end: w.e }] : []) : intersectIntervals(w.s, w.e, [a.trusted]);
        for (const x of spans) {
          freed.push({ workEventId: w.o.eventId, start: formatInstant(x.start), end: formatInstant(x.end), minutes: (x.end - x.start) / MS_MINUTE });
        }
      }
      freed.sort((p, q) => Date.parse(p.start) - Date.parse(q.start) || (p.workEventId < q.workEventId ? -1 : p.workEventId > q.workEventId ? 1 : 0));
    }
    const status = a.trusted === null ? 'not-applied' : a.trusted.end < a.e ? 'partly-applied' : 'applied';
    return {
      eventId: a.o.eventId,
      calendarId: a.o.calendarId,
      userId: a.ownerId,
      kind: a.o.kind,
      allDay: a.allDay,
      start: formatInstant(a.s),
      end: formatInstant(a.e),
      status,
      trusted: a.trusted ? { start: formatInstant(a.trusted.start), end: formatInstant(a.trusted.end) } : null,
      freed,
      freedMinutes: freed.reduce((n, f) => n + f.minutes, 0),
    };
  });
}
