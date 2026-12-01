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

const fmtTime = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
const fmtWeekdayShort = new Intl.DateTimeFormat('en-GB', { weekday: 'short' });
const fmtWeekdayLong = new Intl.DateTimeFormat('en-GB', { weekday: 'long' });
const fmtMonthYear = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' });
const fmtDayMonth = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const fmtFull = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
const fmtFullYear = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const fmtShortDate = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });

export const formatTime = (d: Date): string => fmtTime.format(d);
export const formatWeekdayShort = (d: Date): string => fmtWeekdayShort.format(d);
export const formatWeekdayLong = (d: Date): string => fmtWeekdayLong.format(d);
export const formatMonthYear = (d: Date): string => fmtMonthYear.format(d);
export const formatDayMonth = (d: Date): string => fmtDayMonth.format(d);
export const formatFullDate = (d: Date): string => fmtFull.format(d);
export const formatFullDateYear = (d: Date): string => fmtFullYear.format(d);
export const formatShortDate = (d: Date): string => fmtShortDate.format(d);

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
