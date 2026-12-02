// Together Time intelligence for "Find Next Together Time" / "Find Next Slot" and
// the "Suggested Together Time" card. Built only on calculateAvailability, so the
// same buffers, coverage rules and DST handling apply. Pure and deterministic:
// "now" is always passed in, and nothing is ever booked.
import {
  DEFAULT_ZONE,
  type AvailabilityInput,
  type DayAvailability,
  type FreeWindow,
  type IanaZone,
  type Instant,
  type LocalDate,
  type LocalTime,
  type UserId,
  type Weekday,
} from '@synclife/contracts';
import { calculateAvailability } from './availability';
import { MS_DAY, MS_MINUTE, WEEKDAY_CODES, dayOfWall, formatInstant, formatLocalDate, parseInstant, parseLocalDate, parseLocalTime, wallAtDay, weekdayOf } from './civil';
import { isKnownZone, toWall, wallToInstantCompatible } from './tz';

/** Preferences for ranking windows. Every field is optional. */
export interface TogetherPreferences {
  /** Zone used to judge evenings. Defaults to DEFAULT_ZONE; pass AvailabilityInput.zone. */
  zone?: IanaZone;
  /** Windows shorter than this are never suggested (default 60). */
  minMinutes?: number;
  /** Per-weekday overrides of `minMinutes`, for example `{ SA: 180, SU: 180 }`. */
  minMinutesByWeekday?: Partial<Record<Weekday, number>>;
  /** The length bonus grows linearly up to this many minutes (default 240). */
  idealMinutes?: number;
  /** Evening band, local wall clock (default 17:00 to 22:30; an end at or before the start is next day). */
  eveningStart?: LocalTime;
  eveningEnd?: LocalTime;
  /** Free evening minutes that earn the full evening bonus (default 120). */
  eveningFullMinutes?: number;
  /** Days that count as the weekend (default SA, SU). */
  weekendDays?: Weekday[];
  /** Points for each preference (defaults: length 40, evening 25, weekend 25, soon 0). */
  weights?: { length?: number; evening?: number; weekend?: number; soon?: number };
  /** `soon` points fall linearly to zero over this many days after `from` (default 14). */
  soonDays?: number;
  /** Reference date for `soon` (default: the first day given). */
  from?: LocalDate;
  /** Return at most this many windows (default: all). */
  limit?: number;
}

/** Structured explanation of a ranked window; the UI turns these into words. */
export type TogetherReason =
  | { code: 'length'; minutes: number; points: number }
  | { code: 'evening'; minutes: number; points: number }
  | { code: 'weekend'; weekday: Weekday; points: number }
  | { code: 'soon'; daysAhead: number; points: number }
  /** The window was already open at the search instant and has been shortened to start then. */
  | { code: 'in-progress'; originalStart: Instant; originalMinutes: number };

/** A free window with its local date, score and reasons. `startReason`/`endReason` are the engine's own. */
export interface RankedWindow extends FreeWindow {
  date: LocalDate;
  weekday: Weekday;
  /** Whole points: the sum of the reasons' points. Higher is better. */
  score: number;
  reasons: TogetherReason[];
}

export interface FindNextOptions {
  /** Ranking preferences (used for the minimums and to explain the result). `zone` defaults to the input zone. */
  preferences?: TogetherPreferences;
  /** Stop after this many local days from the day of `after` (default: the end of `input.range`). */
  maxDays?: number;
  /** Offer a window that is already open at `after`, shortened to start then (default true). */
  allowInProgress?: boolean;
}

export type NextTogetherResult =
  | {
      status: 'found';
      window: RankedWindow;
      /** Unknown days passed over before the window (empty when coverage is a simple cut-off). */
      skippedUnknown: LocalDate[];
    }
  | {
      /** No window on known days; the search reached days where someone's rota is unknown. Never treated as free. */
      status: 'unknown';
      unknownFrom: LocalDate;
      unknownFor: UserId[];
      searchedFrom: LocalDate;
      /** Exclusive. */
      searchedUntil: LocalDate;
    }
  | {
      /** Every day searched is known and none has a qualifying window. */
      status: 'none';
      searchedFrom: LocalDate;
      /** Exclusive. */
      searchedUntil: LocalDate;
    };

const DEFAULTS = {
  minMinutes: 60,
  idealMinutes: 240,
  eveningStart: '17:00',
  eveningEnd: '22:30',
  eveningFullMinutes: 120,
  weekendDays: ['SA', 'SU'] as Weekday[],
  weights: { length: 40, evening: 25, weekend: 25, soon: 0 },
  soonDays: 14,
};

/** Days computed per calculateAvailability call while searching. */
const SEARCH_CHUNK_DAYS = 14;

interface Prefs {
  zone: string;
  minMinutes: number;
  minByWeekday: Map<number, number>;
  idealMinutes: number;
  eveningStart: number;
  eveningEnd: number;
  eveningFull: number;
  weekend: Set<number>;
  weights: { length: number; evening: number; weekend: number; soon: number };
  soonDays: number;
  from: number | null;
  limit: number;
}

const nonNegative = (v: unknown, name: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new RangeError(`Together Time: ${name} must be a non-negative number`);
  return v;
};

function weekdayIndex(w: unknown, name: string): number {
  const i = (WEEKDAY_CODES as readonly unknown[]).indexOf(w);
  if (i < 0) throw new RangeError(`Together Time: ${name} must contain weekday codes MO..SU`);
  return i;
}

function normalise(p: TogetherPreferences | undefined, zoneFallback: string): Prefs {
  const q = p ?? {};
  const zone = q.zone ?? zoneFallback;
  if (!isKnownZone(zone)) throw new RangeError(`Together Time: unknown time zone ${String(zone)}`);
  const eveningStart = parseLocalTime(q.eveningStart ?? DEFAULTS.eveningStart);
  const eveningEnd = parseLocalTime(q.eveningEnd ?? DEFAULTS.eveningEnd);
  if (eveningStart === null || eveningEnd === null) throw new RangeError('Together Time: eveningStart and eveningEnd must be HH:mm');
  const minByWeekday = new Map<number, number>();
  for (const [k, v] of Object.entries(q.minMinutesByWeekday ?? {})) {
    if (v === undefined) continue;
    minByWeekday.set(weekdayIndex(k, 'minMinutesByWeekday'), nonNegative(v, `minMinutesByWeekday.${k}`));
  }
  const weekendList = q.weekendDays ?? DEFAULTS.weekendDays;
  if (!Array.isArray(weekendList)) throw new RangeError('Together Time: weekendDays must be an array');
  const w = { ...DEFAULTS.weights, ...(q.weights ?? {}) };
  let from: number | null = null;
  if (q.from !== undefined) {
    from = parseLocalDate(q.from);
    if (from === null) throw new RangeError('Together Time: from must be YYYY-MM-DD');
  }
  const limit = q.limit === undefined ? Number.POSITIVE_INFINITY : q.limit;
  if (limit !== Number.POSITIVE_INFINITY && (!Number.isInteger(limit) || limit < 0)) throw new RangeError('Together Time: limit must be a whole number >= 0');
  const idealMinutes = nonNegative(q.idealMinutes ?? DEFAULTS.idealMinutes, 'idealMinutes');
  const eveningFull = nonNegative(q.eveningFullMinutes ?? DEFAULTS.eveningFullMinutes, 'eveningFullMinutes');
  const soonDays = nonNegative(q.soonDays ?? DEFAULTS.soonDays, 'soonDays');
  return {
    zone,
    minMinutes: nonNegative(q.minMinutes ?? DEFAULTS.minMinutes, 'minMinutes'),
    minByWeekday,
    idealMinutes: Math.max(idealMinutes, 1),
    eveningStart,
    eveningEnd,
    eveningFull: Math.max(eveningFull, 1),
    weekend: new Set(weekendList.map((d) => weekdayIndex(d, 'weekendDays'))),
    weights: {
      length: nonNegative(w.length, 'weights.length'),
      evening: nonNegative(w.evening, 'weights.evening'),
      weekend: nonNegative(w.weekend, 'weights.weekend'),
      soon: nonNegative(w.soon, 'weights.soon'),
    },
    soonDays: Math.max(soonDays, 1),
    from,
    limit,
  };
}

const minimumFor = (p: Prefs, day: number): number => p.minByWeekday.get(weekdayOf(day)) ?? p.minMinutes;

/** Scores one window on local date `day` (epoch day). `extra` reasons come first. */
function score(w: FreeWindow, day: number, p: Prefs, extra: TogetherReason[]): RankedWindow {
  const start = Date.parse(w.start);
  const end = Date.parse(w.end);
  const reasons: TogetherReason[] = [...extra];
  const lengthPoints = Math.round((p.weights.length * Math.min(w.minutes, p.idealMinutes)) / p.idealMinutes);
  reasons.push({ code: 'length', minutes: w.minutes, points: lengthPoints });

  const evStart = wallToInstantCompatible(p.zone, wallAtDay(day) + p.eveningStart * MS_MINUTE);
  const evEnd = wallToInstantCompatible(p.zone, wallAtDay(p.eveningEnd > p.eveningStart ? day : day + 1) + p.eveningEnd * MS_MINUTE);
  const evening = Math.max(0, Math.min(end, evEnd) - Math.max(start, evStart)) / MS_MINUTE;
  const eveningPoints = Math.round((p.weights.evening * Math.min(evening, p.eveningFull)) / p.eveningFull);
  if (eveningPoints > 0) reasons.push({ code: 'evening', minutes: evening, points: eveningPoints });

  const wd = weekdayOf(day);
  const weekday = WEEKDAY_CODES[wd]!;
  const weekendPoints = p.weekend.has(wd) ? Math.round(p.weights.weekend) : 0;
  if (weekendPoints > 0) reasons.push({ code: 'weekend', weekday, points: weekendPoints });

  if (p.weights.soon > 0 && p.from !== null) {
    const daysAhead = Math.max(0, day - p.from);
    const soonPoints = Math.round(p.weights.soon * Math.max(0, 1 - daysAhead / p.soonDays));
    if (soonPoints > 0) reasons.push({ code: 'soon', daysAhead, points: soonPoints });
  }
  const total = reasons.reduce((sum, r) => sum + ('points' in r ? r.points : 0), 0);
  return { ...w, date: formatLocalDate(day), weekday, score: total, reasons };
}

function compareRanked(a: RankedWindow, b: RankedWindow): number {
  if (a.score !== b.score) return b.score - a.score;
  const as = Date.parse(a.start);
  const bs = Date.parse(b.start);
  if (as !== bs) return as - bs;
  if (a.minutes !== b.minutes) return b.minutes - a.minutes;
  const ae = Date.parse(a.end);
  const be = Date.parse(b.end);
  if (ae !== be) return ae - be;
  return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
}

const isUnknownDay = (d: DayAvailability): boolean => d.status === 'unknown' || (Array.isArray(d.unknownFor) && d.unknownFor.length > 0);

/**
 * Ranks the free windows of `days` (from calculateAvailability), best first.
 * - Days that are `unknown` for anyone contribute nothing (never free).
 * - Windows shorter than the minimum for their weekday are dropped.
 * - Score = length points (linear up to `idealMinutes`) + evening points (free
 *   minutes inside the evening band, full at `eveningFullMinutes`) + weekend
 *   points + optional `soon` points. Points are whole numbers.
 * - Ties: earlier start, then longer, then earlier end, then date. The order is
 *   fully deterministic for the same input.
 * Throws RangeError for invalid preferences.
 */
export function rankTogetherWindows(days: DayAvailability[], preferences?: TogetherPreferences): RankedWindow[] {
  const p = normalise(preferences, DEFAULT_ZONE);
  const list = Array.isArray(days) ? days : [];
  if (p.from === null && list.length > 0) p.from = parseLocalDate(list[0]?.date);
  const out: RankedWindow[] = [];
  for (const d of list) {
    if (isUnknownDay(d)) continue;
    const day = parseLocalDate(d.date);
    if (day === null) continue;
    const min = minimumFor(p, day);
    for (const w of d.windows ?? []) {
      if (!(w.minutes > 0) || w.minutes < min) continue;
      out.push(score(w, day, p, []));
    }
  }
  out.sort(compareRanked);
  return p.limit === Number.POSITIVE_INFINITY ? out : out.slice(0, p.limit);
}

/**
 * The next Together Time window after `after`, in time order ("Find Next").
 * - Searches the local days of `input.range` from the day before `after`'s
 *   local date (windows can run past midnight), in chunks, stopping at the first
 *   window that ends after `after` and meets the minimum for its weekday
 *   (`preferences.minMinutes` or its weekday override, default
 *   `input.rules.minWindowMinutes`; never below `rules.minWindowMinutes`).
 * - A window already open at `after` is shortened to start at `after` (rounded
 *   up to the minute) and must still meet the minimum; it carries an
 *   `in-progress` reason. `allowInProgress: false` skips such windows.
 * - Unknown days are never free: they are passed over, and if no window is
 *   found the result is `unknown` (with the first unknown date and partners),
 *   not `none`.
 * - To step through suggestions call again with `after = result.window.end`.
 * Occurrences in `input` must cover the searched days plus a day either side.
 * Throws RangeError for a malformed `after`, input or preferences.
 */
export function findNextTogetherWindow(input: AvailabilityInput, after: Instant, options?: FindNextOptions): NextTogetherResult {
  const afterMs = parseInstant(after);
  if (afterMs === null) throw new RangeError('findNextTogetherWindow: after must be an ISO 8601 UTC instant');
  if (!isKnownZone(input?.zone)) throw new RangeError(`findNextTogetherWindow: unknown time zone ${String(input?.zone)}`);
  const firstDay = parseLocalDate(input.range?.startDate);
  const endDay = parseLocalDate(input.range?.endDate);
  if (firstDay === null || endDay === null) throw new RangeError('findNextTogetherWindow: range dates must be YYYY-MM-DD');
  const prefs = normalise({ minMinutes: input.rules?.minWindowMinutes, ...(options?.preferences ?? {}) }, input.zone);
  const maxDays = options?.maxDays;
  if (maxDays !== undefined && (!Number.isInteger(maxDays) || maxDays < 1)) throw new RangeError('findNextTogetherWindow: maxDays must be a whole number >= 1');
  const allowInProgress = options?.allowInProgress !== false;
  const cursor = Math.ceil(afterMs / MS_MINUTE) * MS_MINUTE;

  const afterDay = dayOfWall(toWall(input.zone, afterMs));
  const from = Math.max(firstDay, afterDay - 1);
  const until = Math.min(endDay, maxDays === undefined ? endDay : afterDay + maxDays);
  if (prefs.from === null) prefs.from = Math.max(firstDay, afterDay);
  const searchedFrom = formatLocalDate(Math.min(from, until));
  const skippedUnknown: LocalDate[] = [];
  let firstUnknown: DayAvailability | null = null;

  // Each chunk only needs occurrences whose busy block (with buffers) can reach it.
  const bufferMs = (Math.max(0, input.rules.travelMinutes) * 2 + Math.max(0, input.rules.restAfterNightMinutes)) * MS_MINUTE;
  const marginMs = 3 * MS_DAY + bufferMs;
  const timedOcc = (input.occurrences ?? []).map((o) => ({ o, s: Date.parse(o.start), e: Date.parse(o.end) }));
  for (let chunk = from; chunk < until; chunk += SEARCH_CHUNK_DAYS) {
    const chunkEnd = Math.min(until, chunk + SEARCH_CHUNK_DAYS);
    const lo = wallAtDay(chunk) - marginMs;
    const hi = wallAtDay(chunkEnd) + marginMs;
    const occurrences = timedOcc.filter((x) => !(x.e < lo || x.s > hi) || !Number.isFinite(x.s) || !Number.isFinite(x.e)).map((x) => x.o);
    const days = calculateAvailability({ ...input, occurrences, range: { startDate: formatLocalDate(chunk), endDate: formatLocalDate(chunkEnd) } });
    for (const d of days) {
      const day = parseLocalDate(d.date)!;
      if (isUnknownDay(d)) {
        // The day before `after` only matters if its waking hours run past `after`.
        if (day >= afterDay || (d.wake !== undefined && Date.parse(d.wake.end) > cursor)) {
          skippedUnknown.push(d.date);
          firstUnknown ??= d;
        }
        continue;
      }
      const min = Math.max(minimumFor(prefs, day), input.rules.minWindowMinutes);
      for (const w of d.windows) {
        const ws = Date.parse(w.start);
        const we = Date.parse(w.end);
        if (we <= cursor) continue;
        if (ws < cursor) {
          if (!allowInProgress) continue;
          const minutes = (we - cursor) / MS_MINUTE;
          if (minutes < min || minutes <= 0) continue;
          const clipped: FreeWindow = { ...w, start: formatInstant(cursor), minutes };
          return { status: 'found', window: score(clipped, day, prefs, [{ code: 'in-progress', originalStart: w.start, originalMinutes: w.minutes }]), skippedUnknown };
        }
        if (w.minutes < min) continue;
        return { status: 'found', window: score(w, day, prefs, []), skippedUnknown };
      }
    }
  }
  const searchedUntil = formatLocalDate(Math.max(from, until));
  if (firstUnknown) {
    return { status: 'unknown', unknownFrom: firstUnknown.date, unknownFor: [...firstUnknown.unknownFor], searchedFrom, searchedUntil };
  }
  return { status: 'none', searchedFrom, searchedUntil };
}
