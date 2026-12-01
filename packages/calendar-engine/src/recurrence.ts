// RRULE-subset day generation in local (zone-free) date space.
// Semantics follow RFC 5545 for the supported parts:
// - DTSTART (the event's own start date) is always the first instance and counts
//   towards `count`, even if it does not match the rule.
// - daily + byWeekday: byWeekday limits (filters) the generated days.
// - weekly: weeks start on Monday (WKST=MO); byWeekday expands within each week,
//   default is the DTSTART weekday; `interval` counts weeks from DTSTART's week.
// - monthly: same day-of-month as DTSTART; months without that day are skipped
//   (no clamping). With byWeekday: every matching weekday of the month.
// - yearly: same month and day as DTSTART (29 Feb only in leap years). With
//   byWeekday: every matching weekday of the year.
// - `count` counts generated instances before exceptions are removed (EXDATE
//   semantics), so a cancelled occurrence does not extend the series.
// - `until` is the last local date an instance may start on (inclusive).
import type { Recurrence } from '@synclife/contracts';
import { WEEKDAY_CODES, daysInMonth, epochDayToYmd, parseLocalDate, weekdayOf, ymdToEpochDay } from './civil';

export interface RuleSpec {
  startDay: number;
  freq: Recurrence['freq'];
  interval: number;
  /** Sorted, distinct weekday indices (Monday = 0), or null when not given. */
  weekdays: number[] | null;
  count: number | null;
  untilDay: number | null;
}

/** Hard ceiling on rule periods visited for one series in one call (runaway guard). */
export const MAX_RULE_PERIODS = 1_000_000;

const FREQS = new Set(['daily', 'weekly', 'monthly', 'yearly']);

/** Builds a rule spec, or null when the recurrence is not usable (see validateEvent for reasons). */
export function toRuleSpec(r: Recurrence, startDay: number): RuleSpec | null {
  if (typeof r !== 'object' || r === null || !FREQS.has(r.freq)) return null;
  if (!Number.isInteger(r.interval) || r.interval < 1) return null;
  if (r.count !== undefined && (!Number.isInteger(r.count) || r.count < 1)) return null;
  if (r.count !== undefined && r.until !== undefined) return null;
  let untilDay: number | null = null;
  if (r.until !== undefined) {
    untilDay = parseLocalDate(r.until);
    if (untilDay === null) return null;
  }
  let weekdays: number[] | null = null;
  if (r.byWeekday !== undefined) {
    if (!Array.isArray(r.byWeekday) || r.byWeekday.length === 0) return null;
    const idx = r.byWeekday.map((w) => (WEEKDAY_CODES as readonly string[]).indexOf(w));
    if (idx.some((i) => i < 0)) return null;
    weekdays = [...new Set(idx)].sort((a, b) => a - b);
  }
  return { startDay, freq: r.freq, interval: r.interval, weekdays, count: r.count ?? null, untilDay };
}

function monthIndex(day: number): number {
  const { year, month0 } = epochDayToYmd(day);
  return year * 12 + month0;
}

/** First period index whose days could be >= fromDay (only used when there is no count). */
function firstPeriod(spec: RuleSpec, fromDay: number): number {
  const { startDay, interval } = spec;
  if (fromDay <= startDay) return 0;
  switch (spec.freq) {
    case 'daily':
      return Math.floor((fromDay - startDay) / interval);
    case 'weekly':
      return Math.floor((fromDay - (startDay - weekdayOf(startDay))) / (7 * interval));
    case 'monthly':
      return Math.floor((monthIndex(fromDay) - monthIndex(startDay)) / interval);
    case 'yearly':
      return Math.floor((epochDayToYmd(fromDay).year - epochDayToYmd(startDay).year) / interval);
  }
}

/** Days of period k (ascending) and the first day of the period. */
function period(spec: RuleSpec, k: number): { periodStart: number; days: number[] } {
  const { startDay, interval, weekdays } = spec;
  const wantWeekday = (d: number) => weekdays === null || weekdays.includes(weekdayOf(d));
  switch (spec.freq) {
    case 'daily': {
      const d = startDay + k * interval;
      return { periodStart: d, days: wantWeekday(d) ? [d] : [] };
    }
    case 'weekly': {
      const ws = startDay - weekdayOf(startDay) + k * 7 * interval;
      const wds = weekdays ?? [weekdayOf(startDay)];
      return { periodStart: ws, days: wds.map((w) => ws + w) };
    }
    case 'monthly': {
      const start = epochDayToYmd(startDay);
      const mi = start.year * 12 + start.month0 + k * interval;
      const year = Math.floor(mi / 12);
      const month0 = mi - year * 12;
      const first = ymdToEpochDay(year, month0, 1);
      const dim = daysInMonth(year, month0);
      if (weekdays !== null) {
        const days: number[] = [];
        for (let i = 0; i < dim; i++) if (wantWeekday(first + i)) days.push(first + i);
        return { periodStart: first, days };
      }
      return { periodStart: first, days: start.day <= dim ? [first + start.day - 1] : [] };
    }
    case 'yearly': {
      const start = epochDayToYmd(startDay);
      const year = start.year + k * interval;
      const first = ymdToEpochDay(year, 0, 1);
      if (weekdays !== null) {
        const next = ymdToEpochDay(year + 1, 0, 1);
        const days: number[] = [];
        for (let d = first; d < next; d++) if (wantWeekday(d)) days.push(d);
        return { periodStart: first, days };
      }
      const ok = start.day <= daysInMonth(year, start.month0);
      return { periodStart: first, days: ok ? [ymdToEpochDay(year, start.month0, start.day)] : [] };
    }
  }
}

/**
 * Yields instance start days in ascending order: DTSTART first, then rule days,
 * stopping after `toDay`, `until` or `count`. When the rule has no `count`, periods
 * entirely before `fromDay` are skipped arithmetically (no iteration from DTSTART),
 * and days before `fromDay` are not yielded.
 */
export function* ruleDays(spec: RuleSpec, fromDay: number, toDay: number): Generator<number> {
  const last = spec.untilDay === null ? toDay : Math.min(toDay, spec.untilDay);
  if (spec.startDay > last) return;
  const limit = spec.count ?? Number.POSITIVE_INFINITY;
  const floor = spec.count === null ? fromDay : Number.NEGATIVE_INFINITY;
  if (spec.startDay >= floor) yield spec.startDay;
  let generated = 1;
  if (generated >= limit) return;
  const k0 = spec.count === null ? Math.max(0, firstPeriod(spec, fromDay)) : 0;
  for (let k = k0; k < k0 + MAX_RULE_PERIODS; k++) {
    const { periodStart, days } = period(spec, k);
    if (periodStart > last) return;
    for (const d of days) {
      if (d <= spec.startDay) continue;
      if (d > last) return;
      generated++;
      if (d >= floor) yield d;
      if (generated >= limit) return;
    }
  }
}
