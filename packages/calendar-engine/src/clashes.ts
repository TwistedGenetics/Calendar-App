// detectClashes: pairwise overlaps between occurrences with a sweep line.
import type { Clash, Occurrence } from '@synclife/contracts';
import { MS_MINUTE } from './civil';

interface Item {
  o: Occurrence;
  s: number;
  e: number;
}

/**
 * Every pair of occurrences whose half-open intervals overlap, across and within
 * calendars. `a` never starts after `b`; output is ordered by `b`'s start then
 * `a`'s start. Touching intervals (end == start) do not clash. Zero-length or
 * unparsable occurrences and exact duplicates (same eventId and start) are
 * ignored. `ignoreAllDay` (default false) drops all-day occurrences first.
 * O(n log n + n*k + pairs), where k is the number of simultaneously open items.
 */
export function detectClashes(occurrences: Occurrence[], options: { ignoreAllDay?: boolean } = {}): Clash[] {
  const items: Item[] = [];
  for (const o of occurrences) {
    if (options?.ignoreAllDay && o.allDay) continue;
    const s = Date.parse(o.start);
    const e = Date.parse(o.end);
    if (Number.isFinite(s) && Number.isFinite(e) && e > s) items.push({ o, s, e });
  }
  items.sort((x, y) => x.s - y.s || x.e - y.e || (x.o.eventId < y.o.eventId ? -1 : x.o.eventId > y.o.eventId ? 1 : 0));

  const clashes: Clash[] = [];
  let active: Item[] = [];
  for (const cur of items) {
    active = active.filter((a) => a.e > cur.s);
    for (const a of active) {
      if (a.s === cur.s && a.o.eventId === cur.o.eventId) continue;
      clashes.push({ a: a.o, b: cur.o, overlapMinutes: (Math.min(a.e, cur.e) - cur.s) / MS_MINUTE });
    }
    active.push(cur);
  }
  return clashes;
}
