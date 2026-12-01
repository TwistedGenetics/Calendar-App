// Explicit IANA time-zone helpers (no implicit device-zone conversion).
// Used by the prototype engine (services/prototypeEngine.ts) and the synthetic
// seed. Pure functions over contract primitives: Instant ("...Z"), LocalDate
// ("YYYY-MM-DD"), LocalTime ("HH:mm"), IanaZone.
import { DEFAULT_ZONE, isValidLocalDate, isValidZone } from '@synclife/contracts';
import type { DstPolicy, IanaZone, Instant, LocalDate, LocalResolution, LocalTime } from '@synclife/contracts';

const MS_MINUTE = 60_000;
const MS_DAY = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: IanaZone): Intl.DateTimeFormat {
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

export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function toMs(at: Instant | Date | number): number {
  return typeof at === 'number' ? at : typeof at === 'string' ? Date.parse(at) : at.getTime();
}

/** ISO 8601 UTC instant without a redundant ".000". */
export function toInstant(at: Date | number): Instant {
  return new Date(toMs(at)).toISOString().replace('.000Z', 'Z');
}

export function wallClock(at: Instant | Date | number, zone: IanaZone): WallClock {
  const parts = formatter(zone).formatToParts(new Date(toMs(at)));
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') };
}

/** Offset of `zone` from UTC at an instant, in minutes (60 for BST, 0 for GMT). */
export function offsetMinutes(at: Instant | Date | number, zone: IanaZone): number {
  const ms = toMs(at);
  const w = wallClock(ms, zone);
  return Math.round((Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - ms) / MS_MINUTE);
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

export function localDateOf(at: Instant | Date | number, zone: IanaZone): LocalDate {
  const w = wallClock(at, zone);
  return `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}`;
}

export function localTimeOf(at: Instant | Date | number, zone: IanaZone): LocalTime {
  const w = wallClock(at, zone);
  return `${pad(w.hour)}:${pad(w.minute)}`;
}

function splitDate(date: LocalDate): [number, number, number] {
  const [y, m, d] = date.split('-').map(Number);
  return [y!, m!, d!];
}

export function addLocalDays(date: LocalDate, n: number): LocalDate {
  const [y, m, d] = splitDate(date);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Whole days from `a` to `b` (b - a). */
export function localDaysBetween(a: LocalDate, b: LocalDate): number {
  const [ay, am, ad] = splitDate(a);
  const [by, bm, bd] = splitDate(b);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / MS_DAY);
}

/** Monday = 0 ... Sunday = 6 (UK week). */
export function weekdayMon0(date: LocalDate): number {
  const [y, m, d] = splitDate(date);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

export function mondayOf(date: LocalDate): LocalDate {
  return addLocalDays(date, -weekdayMon0(date));
}

export function addLocalMonths(date: LocalDate, n: number): LocalDate | null {
  const [y, m, d] = splitDate(date);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const candidate = `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(d)}`;
  return isValidLocalDate(candidate) ? candidate : null;
}

export function minutesToTime(minutes: number): LocalTime {
  const m = ((minutes % 1440) + 1440) % 1440;
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}

export function timeToMinutes(time: LocalTime): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * Resolves a wall-clock date and time in `zone` to a UTC instant with an explicit
 * DST policy. Spring-forward gaps are "nonexistent", fall-back overlaps "ambiguous".
 */
export function resolveWallClock(date: LocalDate, time: LocalTime, zone: IanaZone, policy: DstPolicy): LocalResolution {
  const minutes = timeToMinutes(time);
  if (!isValidLocalDate(date) || minutes === null || !isValidZone(zone)) return { ok: false, reason: 'invalid' };
  const [y, m, d] = splitDate(date);
  const naive = Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60);
  const before = offsetMinutes(naive - MS_DAY / 2, zone);
  const after = offsetMinutes(naive + MS_DAY / 2, zone);
  const valid = [...new Set([naive - before * MS_MINUTE, naive - after * MS_MINUTE])]
    .filter((t) => t + offsetMinutes(t, zone) * MS_MINUTE === naive)
    .sort((a, b) => a - b);
  if (valid.length === 1) return { ok: true, instant: toInstant(valid[0]!), adjusted: false };
  if (valid.length === 0) {
    if (policy.nonexistent === 'reject') return { ok: false, reason: 'nonexistent' };
    // Shift forward by the length of the gap: 01:30 on a spring-forward night becomes 02:30.
    return { ok: true, instant: toInstant(naive - before * MS_MINUTE), adjusted: true };
  }
  const [earlier, later] = [valid[0]!, valid[valid.length - 1]!];
  if (policy.ambiguous === 'reject') return { ok: false, reason: 'ambiguous', candidates: [toInstant(earlier), toInstant(later)] };
  return { ok: true, instant: toInstant(policy.ambiguous === 'earlier' ? earlier : later), adjusted: false };
}

/** Lenient policy for synthetic data and day boundaries (never fails on a valid date). */
export const LENIENT_DST: DstPolicy = { ambiguous: 'earlier', nonexistent: 'shift-forward' };

/** Instant of local midnight starting `date` in `zone`. */
export function startOfLocalDay(date: LocalDate, zone: IanaZone): Instant {
  const r = resolveWallClock(date, '00:00', zone, LENIENT_DST);
  if (!r.ok) throw new Error(`Cannot resolve ${date} in ${zone}`);
  return r.instant;
}

/**
 * The zone this device displays in. The prototype renders JavaScript Dates in the
 * device zone, so new events are resolved in the same zone; it falls back to the
 * product default (Europe/London).
 */
export function deviceZone(): IanaZone {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone && isValidZone(zone) ? zone : DEFAULT_ZONE;
  } catch {
    return DEFAULT_ZONE;
  }
}
