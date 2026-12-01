// Time-zone maths on top of the platform tz database (Intl.DateTimeFormat).
// Temporal is not available, so offsets are derived from formatToParts and every
// wall-clock -> instant conversion is explicit about DST gaps and overlaps.
import { MS_DAY, MS_HOUR } from './civil';

const formatters = new Map<string, Intl.DateTimeFormat | null>();

function formatterFor(zone: string): Intl.DateTimeFormat | null {
  let f = formatters.get(zone);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        era: 'short',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      });
    } catch {
      f = null;
    }
    formatters.set(zone, f);
  }
  return f;
}

/** True when the platform tz database knows this IANA zone. */
export function isKnownZone(zone: unknown): zone is string {
  return typeof zone === 'string' && zone.length > 0 && formatterFor(zone) !== null;
}

function requireFormatter(zone: string): Intl.DateTimeFormat {
  const f = formatterFor(zone);
  if (!f) throw new RangeError(`Unknown IANA time zone: ${zone}`);
  return f;
}

/** UTC offset of `zone` at instant `t` (epoch ms), in ms (local = utc + offset). */
export function offsetAt(zone: string, t: number): number {
  const parts = requireFormatter(zone).formatToParts(new Date(t));
  let year = 0;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let bc = false;
  for (const p of parts) {
    switch (p.type) {
      case 'year':
        year = Number(p.value);
        break;
      case 'month':
        month = Number(p.value);
        break;
      case 'day':
        day = Number(p.value);
        break;
      case 'hour':
        hour = Number(p.value) % 24;
        break;
      case 'minute':
        minute = Number(p.value);
        break;
      case 'second':
        second = Number(p.value);
        break;
      case 'era':
        bc = /^B/i.test(p.value);
        break;
      default:
        break;
    }
  }
  if (bc) year = 1 - year;
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  d.setUTCHours(hour, minute, second, 0);
  const wholeSeconds = Math.floor(t / 1000) * 1000;
  return d.getTime() - wholeSeconds;
}

/** Wall-clock reading (as "wall ms") of instant `t` in `zone`. */
export function toWall(zone: string, t: number): number {
  return t + offsetAt(zone, t);
}

export type WallResolution =
  | { kind: 'unique'; instant: number }
  | { kind: 'ambiguous'; earlier: number; later: number }
  /** `shifted` is the wall time read with the offset in force before the gap (RFC 5545 3.3.5). */
  | { kind: 'nonexistent'; shifted: number };

/**
 * Finds every instant whose wall-clock reading in `zone` equals `wall`.
 * Fast path probes the offsets a day either side (one transition at most);
 * a slower scan handles anything stranger (for example two transitions in 48 h).
 */
export function resolveWall(zone: string, wall: number): WallResolution {
  const before = offsetAt(zone, wall - MS_DAY);
  const after = offsetAt(zone, wall + MS_DAY);
  if (before === after) {
    const t = wall - before;
    if (offsetAt(zone, t) === before) return { kind: 'unique', instant: t };
    return resolveWallSlow(zone, wall);
  }
  const c1 = wall - before;
  const c2 = wall - after;
  const ok1 = offsetAt(zone, c1) === before;
  const ok2 = offsetAt(zone, c2) === after;
  if (ok1 && ok2) return c1 < c2 ? { kind: 'ambiguous', earlier: c1, later: c2 } : { kind: 'ambiguous', earlier: c2, later: c1 };
  if (ok1) return { kind: 'unique', instant: c1 };
  if (ok2) return { kind: 'unique', instant: c2 };
  if (after > before) return { kind: 'nonexistent', shifted: wall - before };
  return resolveWallSlow(zone, wall);
}

function resolveWallSlow(zone: string, wall: number): WallResolution {
  const offsets = new Set<number>();
  for (let k = -10; k <= 10; k++) offsets.add(offsetAt(zone, wall + k * 3 * MS_HOUR));
  const hits = [...offsets]
    .map((o) => wall - o)
    .filter((t) => toWall(zone, t) === wall)
    .sort((a, b) => a - b);
  const uniq = hits.filter((t, i) => i === 0 || t !== hits[i - 1]);
  if (uniq.length === 1) return { kind: 'unique', instant: uniq[0]! };
  if (uniq.length >= 2) return { kind: 'ambiguous', earlier: uniq[0]!, later: uniq[uniq.length - 1]! };
  // In a gap: read the wall time with the offset in force just before the gap
  // (offsets never exceed +14 h, so the gap starts after wall - 15 h).
  return { kind: 'nonexistent', shifted: wall - offsetAt(zone, wall - 15 * MS_HOUR) };
}

/**
 * Wall time -> instant with the RFC 5545 defaults used for generated occurrences
 * and day boundaries: ambiguous -> earlier, non-existent -> shifted forward by the gap.
 */
export function wallToInstantCompatible(zone: string, wall: number): number {
  const r = resolveWall(zone, wall);
  return r.kind === 'unique' ? r.instant : r.kind === 'ambiguous' ? r.earlier : r.shifted;
}
