// calculateAvailability (Together Time): free windows per local day.
// Ported from the Phase 1 prototype (apps/ui/src/domain/together.ts) onto UTC
// instants, IANA zones and structured reasons.
import type { AvailabilityInput, BusyBlock, Calendar, DayAvailability, FreeWindow, UserId, WindowReason } from '@synclife/contracts';
import { MS_MINUTE, dayOfWall, formatInstant, formatLocalDate, parseLocalDate, parseLocalTime, wallAtDay } from './civil';
import { ABSENCE_KINDS, WORK_KINDS } from './kinds';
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
 * 2. Every timed occurrence on a calendar in `calendars` is busy, except:
 *    all-day occurrences (including rota day markers) never block; `rest` and
 *    `leave` occurrences on work calendars never block, timed or not (they mark
 *    absence from work); occurrences on unknown calendars are ignored.
 *    `shift`/`work` occurrences on work calendars get `travelMinutes` before and
 *    after unless their location matches `travelExemptPattern` (case-insensitive;
 *    an invalid pattern exempts nothing), and `restAfterNightMinutes` after when
 *    they end on a later local day than they start (in `zone`).
 * 3. Busy blocks are subtracted from waking hours; free windows shorter than
 *    `minWindowMinutes` are dropped. Status: good (>= 180 free minutes), limited
 *    (> 0) or none.
 * 4. A day after a partner's `knownUntil`, or any day for a work-calendar owner
 *    with no coverage entry (or an unparsable one), is `unknown` for that partner:
 *    no windows, never free. Busy blocks are still listed.
 * 5. `wake` gives the waking window of every day (unknown days included) as
 *    instants, so the UI can draw it on DST days without resolving times again.
 * Durations are elapsed minutes, so DST days are handled correctly.
 * Throws RangeError for an unknown zone, malformed dates/times, negative
 * minutes or a range longer than MAX_AVAILABILITY_DAYS.
 */
export function calculateAvailability(input: AvailabilityInput): DayAvailability[] {
  const { range, zone, calendars, coverage, rules } = input;
  if (!isKnownZone(zone)) throw new RangeError(`calculateAvailability: unknown time zone ${String(zone)}`);
  const firstDay = parseLocalDate(range?.startDate);
  const endDay = parseLocalDate(range?.endDate);
  if (firstDay === null || endDay === null) throw new RangeError('calculateAvailability: range dates must be YYYY-MM-DD');
  if (endDay <= firstDay) return [];
  if (endDay - firstDay > MAX_AVAILABILITY_DAYS) throw new RangeError(`calculateAvailability: range longer than ${MAX_AVAILABILITY_DAYS} days`);
  const wakeStartMin = parseLocalTime(rules?.wakeStart);
  const wakeEndMin = parseLocalTime(rules?.wakeEnd);
  if (wakeStartMin === null || wakeEndMin === null) throw new RangeError('calculateAvailability: wakeStart and wakeEnd must be HH:mm');
  for (const k of ['travelMinutes', 'restAfterNightMinutes', 'minWindowMinutes'] as const) {
    const v = rules[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new RangeError(`calculateAvailability: rules.${k} must be a non-negative number`);
  }

  const unknownAfter = coverageMap(coverage ?? [], calendars ?? []);
  const blocks = busyBlocks(input);

  const days: DayAvailability[] = [];
  for (let d = firstDay; d < endDay; d++) {
    const wakeStart = wallToInstantCompatible(zone, wallAtDay(d) + wakeStartMin * MS_MINUTE);
    const wakeEnd = wallToInstantCompatible(zone, wallAtDay(wakeEndMin > wakeStartMin ? d : d + 1) + wakeEndMin * MS_MINUTE);
    const unknownFor: UserId[] = [];
    for (const [userId, last] of unknownAfter) if (last !== null && d > last) unknownFor.push(userId);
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

/**
 * userId -> last known epoch day (null = always known, -Infinity = never known).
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

function busyBlocks(input: AvailabilityInput): Block[] {
  const { zone, rules } = input;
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
  for (const o of input.occurrences ?? []) {
    if (o.allDay) continue;
    const cal = byId.get(o.calendarId);
    if (!cal) continue;
    if (cal.kind === 'work' && ABSENCE_KINDS.has(o.kind)) continue;
    const s = Date.parse(o.start);
    const e = Date.parse(o.end);
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue;
    const key = `${o.eventId}|${s}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const workLike = cal.kind === 'work' && WORK_KINDS.has(o.kind);
    const travel = workLike && !(exempt && typeof o.location === 'string' && exempt.test(o.location)) ? rules.travelMinutes : 0;
    const overnight = workLike && dayOfWall(toWall(zone, e - 1)) > dayOfWall(toWall(zone, s));
    const rest = overnight ? rules.restAfterNightMinutes : 0;
    const userId = cal.kind === 'work' ? cal.ownerId : null;
    const start = s - travel * MS_MINUTE;
    const end = e + (travel + rest) * MS_MINUTE;
    blocks.push({
      start,
      end,
      busy: { start: formatInstant(start), end: formatInstant(end), userId, eventId: o.eventId, calendarId: o.calendarId },
      startsReason: { code: 'event-starts', eventId: o.eventId, calendarId: o.calendarId, userId, travelMinutes: travel },
      endsReason: { code: 'event-ends', eventId: o.eventId, calendarId: o.calendarId, userId, travelMinutes: travel, restMinutes: rest },
    });
  }
  return blocks.sort((a, b) => a.start - b.start || a.end - b.end || (a.busy.eventId < b.busy.eventId ? -1 : a.busy.eventId > b.busy.eventId ? 1 : 0));
}
