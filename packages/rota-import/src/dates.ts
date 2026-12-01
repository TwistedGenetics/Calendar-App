// Local date/time helpers. Local dates are handled as plain calendar arithmetic in
// UTC (no zone involved). Wall-clock -> instant conversion is explicit and reports
// DST gaps and overlaps instead of silently picking one (calendar-engine policy
// "reject"; see DEFAULT_DST_POLICY in @synclife/contracts).
import type { Instant, LocalDate, LocalTime } from '@synclife/contracts';

export const WEEKDAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'] as const;
export type WeekdayIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6; // Monday = 0

export const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'] as const;
export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;

export interface Ymd {
  y: number;
  m: number; // 1..12
  d: number;
}

export const pad2 = (n: number): string => String(n).padStart(2, '0');

export function toLocalDate({ y, m, d }: Ymd): LocalDate {
  return `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}`;
}

export function parseLocalDate(date: LocalDate): Ymd {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return { y, m, d };
}

export function isValidYmd({ y, m, d }: Ymd): boolean {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (m < 1 || m > 12 || d < 1) return false;
  return d <= daysInMonth(y, m);
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function addDays(date: LocalDate, days: number): LocalDate {
  const { y, m, d } = parseLocalDate(date);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return toLocalDate({ y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() });
}

export function diffDays(a: LocalDate, b: LocalDate): number {
  const pa = parseLocalDate(a);
  const pb = parseLocalDate(b);
  return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86_400_000);
}

export function weekdayOf(date: LocalDate): WeekdayIndex {
  const { y, m, d } = parseLocalDate(date);
  return ((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7) as WeekdayIndex;
}

export function formatHuman(date: LocalDate): string {
  const { y, m, d } = parseLocalDate(date);
  return `${WEEKDAYS[weekdayOf(date)]!.charAt(0)}${WEEKDAYS[weekdayOf(date)]!.slice(1).toLowerCase()} ${d} ${MONTH_NAMES[m - 1]} ${y}`;
}

export function minutesOf(time: LocalTime): number {
  const [h, m] = time.split(':').map(Number) as [number, number];
  return h * 60 + m;
}

export function timeFromMinutes(total: number): LocalTime {
  const t = ((total % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(t / 60))}:${pad2(t % 60)}`;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(zone, f);
  }
  return f;
}

/** Wall-clock fields of a UTC instant (ms) in `zone`. */
export function wallClock(utcMs: number, zone: string): { date: LocalDate; minutes: number } {
  const parts: Record<string, number> = {};
  for (const p of formatterFor(zone).formatToParts(new Date(utcMs))) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  return {
    date: toLocalDate({ y: parts.year!, m: parts.month!, d: parts.day! }),
    minutes: (parts.hour! % 24) * 60 + parts.minute!,
  };
}

function offsetMinutes(utcMs: number, zone: string): number {
  const w = wallClock(utcMs, zone);
  const { y, m, d } = parseLocalDate(w.date);
  const asUtc = Date.UTC(y, m - 1, d) + w.minutes * 60_000;
  return Math.round((asUtc - Math.floor(utcMs / 60_000) * 60_000) / 60_000);
}

export type LocalInstant = { kind: 'ok'; instant: Instant } | { kind: 'nonexistent' } | { kind: 'ambiguous'; earlier: Instant; later: Instant };

const iso = (ms: number): Instant => new Date(ms).toISOString().replace(/\.000Z$/, 'Z');

/** Resolve a wall-clock time in `zone`. Reports DST gaps (nonexistent) and overlaps (ambiguous). */
export function resolveLocal(date: LocalDate, time: LocalTime, zone: string): LocalInstant {
  const { y, m, d } = parseLocalDate(date);
  const target = Date.UTC(y, m - 1, d) + minutesOf(time) * 60_000;
  const candidates = new Set<number>();
  for (const probe of [target - 14 * 3_600_000, target, target + 14 * 3_600_000]) {
    const utc = target - offsetMinutes(probe, zone) * 60_000;
    const back = wallClock(utc, zone);
    if (back.date === date && back.minutes === minutesOf(time)) candidates.add(utc);
  }
  const sorted = [...candidates].sort((a, b) => a - b);
  if (sorted.length === 0) return { kind: 'nonexistent' };
  if (sorted.length === 1) return { kind: 'ok', instant: iso(sorted[0]!) };
  return { kind: 'ambiguous', earlier: iso(sorted[0]!), later: iso(sorted[sorted.length - 1]!) };
}

/** Local date of an instant in `zone`. */
export function localDateOf(instant: Instant, zone: string): LocalDate {
  return wallClock(Date.parse(instant), zone).date;
}
