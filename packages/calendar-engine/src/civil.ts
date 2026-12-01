// Civil (zone-free) calendar arithmetic. Local dates are handled as "epoch days"
// (days since 1970-01-01 in the proleptic Gregorian calendar) and local wall-clock
// times as "wall milliseconds" (the wall-clock reading encoded as if it were UTC).
// Nothing in this file knows about time zones or DST.

export const MS_MINUTE = 60_000;
export const MS_HOUR = 3_600_000;
export const MS_DAY = 86_400_000;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const INSTANT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;

/** Monday = 0 ... Sunday = 6 (UK week). */
export const WEEKDAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;

/** Parses YYYY-MM-DD into an epoch day, or null when malformed or not a real date. */
export function parseLocalDate(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const m = DATE_RE.exec(value);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo - 1)) return null;
  return ymdToEpochDay(y, mo - 1, d);
}

/** Like Date.UTC but without its 0-99 => 1900-1999 year mapping. */
function civilUtc(y: number, month0: number, day: number): number {
  const dt = new Date(0);
  dt.setUTCFullYear(y, month0, day);
  dt.setUTCHours(0, 0, 0, 0);
  return dt.getTime();
}

/** Parses HH:mm (24-hour) into minutes after midnight, or null. */
export function parseLocalTime(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const m = TIME_RE.exec(value);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Parses a strict ISO 8601 UTC instant ("...Z", optional milliseconds) into epoch ms, or null. */
export function parseInstant(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const m = INSTANT_RE.exec(value);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = [1, 2, 3, 4, 5, 6].map((i) => Number(m[i])) as [number, number, number, number, number, number];
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo - 1) || h > 23 || mi > 59 || s > 59) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

/** Canonical instant text: seconds precision, milliseconds only when non-zero, always "Z". */
export function formatInstant(ms: number): string {
  const iso = new Date(ms).toISOString();
  return iso.endsWith('.000Z') ? `${iso.slice(0, -5)}Z` : iso;
}

export function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/** month0: 0 = January. */
export function daysInMonth(y: number, month0: number): number {
  return [31, isLeapYear(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month0]!;
}

export interface Ymd {
  year: number;
  /** 0 = January */
  month0: number;
  day: number;
}

export function epochDayToYmd(epochDay: number): Ymd {
  const dt = new Date(epochDay * MS_DAY);
  return { year: dt.getUTCFullYear(), month0: dt.getUTCMonth(), day: dt.getUTCDate() };
}

export function ymdToEpochDay(year: number, month0: number, day: number): number {
  return Math.round(civilUtc(year, month0, day) / MS_DAY);
}

export function formatLocalDate(epochDay: number): string {
  const { year, month0, day } = epochDayToYmd(epochDay);
  return `${String(year).padStart(4, '0')}-${String(month0 + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function formatLocalTime(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Monday = 0 ... Sunday = 6. 1970-01-01 was a Thursday. */
export function weekdayOf(epochDay: number): number {
  return (((epochDay + 3) % 7) + 7) % 7;
}

/** Wall-clock ms at local midnight of an epoch day. */
export function wallAtDay(epochDay: number): number {
  return epochDay * MS_DAY;
}

/** Epoch day containing a wall-clock ms value. */
export function dayOfWall(wall: number): number {
  return Math.floor(wall / MS_DAY);
}

/** Milliseconds after local midnight of a wall-clock ms value. */
export function timeOfWall(wall: number): number {
  return wall - dayOfWall(wall) * MS_DAY;
}
