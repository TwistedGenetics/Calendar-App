// VTIMEZONE generation (RFC 5545 3.6.5) from the platform tz database.
// Offset transitions are found by scanning Intl offsets, then each run of
// consecutive yearly transitions with the same month, weekday, wall time and
// offsets is compressed into one observance with
// RRULE:FREQ=YEARLY;BYMONTH=m;BYDAY=nWD (or -1WD for "last"). Anything that does
// not fit a rule is emitted as a single-onset observance, so the component is
// exact for every year scanned whatever the zone's history.
import { MS_DAY, WEEKDAY_CODES, daysInMonth, dayOfWall, epochDayToYmd, timeOfWall, weekdayOf } from '../civil';
import { offsetAt } from '../tz';
import { paramValue } from './text';

interface Transition {
  /** UTC instant (ms) of the change. */
  at: number;
  from: number;
  to: number;
}

/** Offset transitions of `zone` in [from, to) (epoch ms), to the second. */
export function zoneTransitions(zone: string, from: number, to: number): Transition[] {
  const out: Transition[] = [];
  let t = from;
  let prev = offsetAt(zone, t);
  while (t < to) {
    const next = Math.min(t + MS_DAY, to);
    const o = offsetAt(zone, next);
    if (o !== prev) {
      let lo = t;
      let hi = next;
      while (hi - lo > 1000) {
        const mid = Math.floor((lo + hi) / 2000) * 1000;
        if (mid <= lo) break;
        if (offsetAt(zone, mid) === prev) lo = mid;
        else hi = mid;
      }
      out.push({ at: hi, from: prev, to: offsetAt(zone, hi) });
      prev = offsetAt(zone, hi);
      // Several changes inside one day are rare; rescan from the change.
      t = hi;
      continue;
    }
    t = next;
  }
  return out;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** "+HHMM" or "+HHMMSS" (RFC 5545 UTC-OFFSET). */
export function formatOffset(ms: number): string {
  const sign = ms < 0 ? '-' : '+';
  const total = Math.round(Math.abs(ms) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${sign}${pad(h)}${pad(m)}${s ? pad(s) : ''}`;
}

/** Wall ms -> "YYYYMMDDTHHMMSS" (no zone designator). */
export function formatWall(wall: number): string {
  const day = dayOfWall(wall);
  const { year, month0, day: d } = epochDayToYmd(day);
  const tod = Math.round(timeOfWall(wall) / 1000);
  return `${pad(year, 4)}${pad(month0 + 1)}${pad(d)}T${pad(Math.floor(tod / 3600))}${pad(Math.floor((tod % 3600) / 60))}${pad(tod % 60)}`;
}

/** Instant ms -> "YYYYMMDDTHHMMSSZ". */
export const formatUtc = (ms: number): string => `${formatWall(Math.floor(ms / 1000) * 1000)}Z`;

interface Onset {
  t: Transition;
  /** Local wall ms of the onset, read with the offset in force before it. */
  wall: number;
  year: number;
  month0: number;
  day: number;
  weekday: number;
  time: number;
  last: boolean;
  nth: number;
}

function onset(t: Transition): Onset {
  const wall = t.at + t.from;
  const ed = dayOfWall(wall);
  const { year, month0, day } = epochDayToYmd(ed);
  return { t, wall, year, month0, day, weekday: weekdayOf(ed), time: timeOfWall(wall), last: day + 7 > daysInMonth(year, month0), nth: Math.ceil(day / 7) };
}

function sameShape(a: Onset, b: Onset): boolean {
  return a.month0 === b.month0 && a.weekday === b.weekday && a.time === b.time && a.t.from === b.t.from && a.t.to === b.t.to && b.year === a.year + 1;
}

/**
 * The VTIMEZONE component lines for `zone`, exact for transitions in the years
 * [fromYear, toYear]. Observances that are still running at the end of the scan
 * have no UNTIL, so clients extrapolate the current rule.
 */
export function vtimezoneLines(zone: string, fromYear: number, toYear: number): string[] {
  const start = Date.UTC(fromYear, 0, 1) - MS_DAY;
  const end = Date.UTC(toYear + 1, 0, 1) + MS_DAY;
  const transitions = zoneTransitions(zone, start, end);
  const lines = ['BEGIN:VTIMEZONE', `TZID:${paramValue(zone).replace(/"/g, '')}`];
  if (transitions.length === 0) {
    const o = formatOffset(offsetAt(zone, start));
    lines.push('BEGIN:STANDARD', 'DTSTART:19700101T000000', `TZOFFSETFROM:${o}`, `TZOFFSETTO:${o}`, 'END:STANDARD', 'END:VTIMEZONE');
    return lines;
  }
  const lastScanYear = toYear + 1;
  const classes: Record<'DAYLIGHT' | 'STANDARD', Onset[]> = { DAYLIGHT: [], STANDARD: [] };
  for (const t of transitions) classes[t.to > t.from ? 'DAYLIGHT' : 'STANDARD'].push(onset(t));
  const blocks: { at: number; lines: string[] }[] = [];
  for (const kind of ['STANDARD', 'DAYLIGHT'] as const) {
    const list = classes[kind];
    let i = 0;
    while (i < list.length) {
      // Greedy run: consecutive years, same shape, and a consistent "nth" or "last" weekday.
      let j = i;
      let byNth = true;
      let byLast = list[i]!.last;
      while (j + 1 < list.length && sameShape(list[j]!, list[j + 1]!)) {
        const nextNth: boolean = byNth && list[j + 1]!.nth === list[i]!.nth;
        const nextLast: boolean = byLast && list[j + 1]!.last;
        if (!nextNth && !nextLast) break;
        byNth = nextNth;
        byLast = nextLast;
        j++;
      }
      const first = list[i]!;
      const last = list[j]!;
      const body = [`BEGIN:${kind}`, `DTSTART:${formatWall(first.wall)}`, `TZOFFSETFROM:${formatOffset(first.t.from)}`, `TZOFFSETTO:${formatOffset(first.t.to)}`];
      if (j > i) {
        const byday = `${byNth ? first.nth : -1}${WEEKDAY_CODES[first.weekday]}`;
        const open = last.year >= lastScanYear - 1 && j === list.length - 1;
        body.push(`RRULE:FREQ=YEARLY;BYMONTH=${first.month0 + 1};BYDAY=${byday}${open ? '' : `;UNTIL=${formatUtc(last.t.at)}`}`);
      }
      body.push(`END:${kind}`);
      blocks.push({ at: first.t.at, lines: body });
      i = j + 1;
    }
  }
  blocks.sort((a, b) => a.at - b.at);
  for (const b of blocks) lines.push(...b.lines);
  lines.push('END:VTIMEZONE');
  return lines;
}
