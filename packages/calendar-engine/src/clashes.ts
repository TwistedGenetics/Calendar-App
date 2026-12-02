// detectClashes: pairwise overlaps between occurrences with a sweep line.
import type { Clash, ClashOptions, Occurrence } from '@synclife/contracts';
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
 * ignored. Options (all default false; they combine with AND):
 * - `ignoreAllDay` drops all-day occurrences first (clash warnings pass true);
 * - `sameCalendarOnly` keeps only pairs on the same calendar;
 * - `acrossCalendarsOnly` keeps only pairs on different calendars (for example
 *   "your shift clashes with the family dinner"). Setting both returns [].
 * O(n log n + n*k + pairs), where k is the number of simultaneously open items.
 */
export function detectClashes(occurrences: Occurrence[], options: ClashOptions = {}): Clash[] {
  const same = options?.sameCalendarOnly === true;
  const across = options?.acrossCalendarsOnly === true;
  if (same && across) return [];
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
      if (same && a.o.calendarId !== cur.o.calendarId) continue;
      if (across && a.o.calendarId === cur.o.calendarId) continue;
      clashes.push({ a: a.o, b: cur.o, overlapMinutes: (Math.min(a.e, cur.e) - cur.s) / MS_MINUTE });
    }
    active.push(cur);
  }
  return clashes;
}
