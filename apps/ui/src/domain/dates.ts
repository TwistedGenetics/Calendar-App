// Date helpers for the prototype. UK conventions: Monday week start, 24-hour clock,
// en-GB formatting. All arithmetic is local wall-clock; proper IANA time-zone and
// DST resolution is Phase 2 (calendar domain) scope.

export const MS_MINUTE = 60_000;
export const MS_HOUR = 3_600_000;

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(d: Date, n: number): Date {
  // Uses calendar fields (not ms) so DST changes do not shift the wall-clock time.
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes(), d.getSeconds());
}

export function addMonths(d: Date, n: number): Date {
  const target = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return new Date(target.getFullYear(), target.getMonth(), Math.min(d.getDate(), lastDay));
}

export function atTime(day: Date, minutes: number): Date {
  const base = startOfDay(day);
  return new Date(base.getFullYear(), base.getMonth(), base.getDate(), 0, minutes);
}

/** Monday-first week start (UK). */
export function startOfWeek(d: Date): Date {
  const day = startOfDay(d);
  const offset = (day.getDay() + 6) % 7; // Mon=0 ... Sun=6
  return addDays(day, -offset);
}

export function startOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

export function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export function isSameMonth(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
}

export function minutesOfDay(d: Date): number {
  return d.getHours() * 60 + d.getMinutes();
}

export function diffMinutes(a: Date, b: Date): number {
  return Math.round((b.getTime() - a.getTime()) / MS_MINUTE);
}

/** Weeks (Monday-first) covering the month containing `d`. Returns 4-6 rows of 7 days. */
export function monthGrid(d: Date): Date[][] {
  const first = startOfMonth(d);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  const gridStart = startOfWeek(first);
  const weeks: Date[][] = [];
  let cursor = gridStart;
  while (cursor <= last || weeks.length === 0) {
    const week: Date[] = [];
    for (let i = 0; i < 7; i++) week.push(addDays(cursor, i));
    weeks.push(week);
    cursor = addDays(cursor, 7);
  }
  return weeks;
}

export function weekDays(d: Date): Date[] {
  const s = startOfWeek(d);
  return Array.from({ length: 7 }, (_, i) => addDays(s, i));
}

export interface Interval {
  start: Date;
  end: Date;
}

export function overlaps(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end;
}

export function dayInterval(day: Date): Interval {
  const start = startOfDay(day);
  return { start, end: addDays(start, 1) };
}

/** Events that intersect the given local day. Zero-length events count on their start day. */
export function intersectsDay<T extends Interval>(items: T[], day: Date): T[] {
  const range = dayInterval(day);
  return items.filter((e) =>
    e.end.getTime() === e.start.getTime() ? isSameDay(e.start, day) : overlaps(e, range),
  );
}

// Dates and times as the approved screens print them ("Tue 1 Dec", "Thursday 31 December",
// "08:00"), built from the date's own fields in fixed patterns. Intl output differs between
// engines (ICU/CLDR data): WebKit on an older ICU prints "Sun, 3 Jan" where Chromium prints
// "Sun 3 Jan" (Browsers run 46879638219), and "Sep"/"Sept" also varies. The names below are
// Chromium's en-GB output (checked against Chrome for Testing 158), so it is unchanged there.
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec'] as const;
const two = (n: number): string => String(n).padStart(2, '0');
const weekdayLong = (d: Date): string => WEEKDAY_NAMES[d.getDay()]!;
const weekdayShort = (d: Date): string => weekdayLong(d).slice(0, 3);

/** "08:05" (24-hour, local time). */
export const formatTime = (d: Date): string => `${two(d.getHours())}:${two(d.getMinutes())}`;
/** "Mon". */
export const formatWeekdayShort = (d: Date): string => weekdayShort(d);
/** "Monday". */
export const formatWeekdayLong = (d: Date): string => weekdayLong(d);
/** "December 2026". */
export const formatMonthYear = (d: Date): string => `${MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;
/** "1 Dec". */
export const formatDayMonth = (d: Date): string => `${d.getDate()} ${MONTH_SHORT[d.getMonth()]}`;
/** "Thursday 31 December". */
export const formatFullDate = (d: Date): string => `${weekdayLong(d)} ${d.getDate()} ${MONTH_NAMES[d.getMonth()]}`;
/** "Saturday, 30 January 2027". */
export const formatFullDateYear = (d: Date): string => `${weekdayLong(d)}, ${d.getDate()} ${MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;
/** "Tue 1 Dec". */
export const formatShortDate = (d: Date): string => `${weekdayShort(d)} ${d.getDate()} ${MONTH_SHORT[d.getMonth()]}`;

export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} h`;
  return `${h} h ${m} min`;
}

/** "07:00 - 15:00", with "(+1)" when the end falls on a later day (overnight shifts). */
export function formatTimeRange(start: Date, end: Date): string {
  const days = Math.round((startOfDay(end).getTime() - startOfDay(start).getTime()) / (24 * MS_HOUR));
  const endIsMidnight = end.getHours() === 0 && end.getMinutes() === 0 && days === 1;
  const suffix = days > 0 && !endIsMidnight ? ` (+${days})` : '';
  return `${formatTime(start)} – ${endIsMidnight ? '24:00' : formatTime(end)}${suffix}`;
}

export function formatWeekRange(d: Date): string {
  const days = weekDays(d);
  const first = days[0]!;
  const last = days[6]!;
  const sameMonth = first.getMonth() === last.getMonth();
  const left = sameMonth ? String(first.getDate()) : formatDayMonth(first);
  return `${left} – ${formatDayMonth(last)} ${last.getFullYear()}`;
}

export function relativeDayLabel(day: Date, today: Date): string {
  if (isSameDay(day, today)) return 'Today';
  if (isSameDay(day, addDays(today, 1))) return 'Tomorrow';
  return formatShortDate(day);
}

/** ISO-style local date key, e.g. "2026-12-01". */
export function dateKey(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

export function parseDateKey(key: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) || dateKey(d) !== key ? null : d;
}

/** Parses strict 24-hour "HH:MM" into minutes after midnight, or null. */
export function parseHHMM(value: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function minutesToHHMM(minutes: number): string {
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** UK date entry: "05/12/2026" (day first). */
export function formatUkDate(d: Date): string {
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

/**
 * Parses a UK day-first date: D/M/YYYY or DD/MM/YYYY, with "/", "." or "-" (or
 * spaces) between parts. A four-digit year is required so the date is never
 * ambiguous. Returns null for anything else, including impossible dates (31/02).
 */
export function parseUkDate(text: string): Date | null {
  const m = /^\s*(\d{1,2})\s*[/.\- ]\s*(\d{1,2})\s*[/.\- ]\s*(\d{4})\s*$/.exec(text);
  if (!m) return null;
  return parseDateKey(`${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`);
}
