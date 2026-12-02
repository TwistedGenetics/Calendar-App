// Half-open [start, end) intervals of epoch milliseconds. Pure helpers.

export interface Interval {
  start: number;
  end: number;
}

/** Sorted, disjoint union. Touching intervals are joined; empty ones are dropped. Does not mutate. */
export function mergeIntervals(list: readonly Interval[]): Interval[] {
  const sorted = list.filter((x) => x.end > x.start).sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Interval[] = [];
  for (const x of sorted) {
    const last = out[out.length - 1];
    if (last && x.start <= last.end) last.end = Math.max(last.end, x.end);
    else out.push({ start: x.start, end: x.end });
  }
  return out;
}

/** Index of the first interval of a sorted, disjoint list that ends after `t`. */
function firstEndingAfter(list: readonly Interval[], t: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (list[mid]!.end <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** [start, end) minus a sorted, disjoint list: the remaining pieces in order. */
export function subtractIntervals(start: number, end: number, cuts: readonly Interval[]): Interval[] {
  const out: Interval[] = [];
  let cursor = start;
  for (let i = firstEndingAfter(cuts, start); i < cuts.length && cursor < end; i++) {
    const c = cuts[i]!;
    if (c.start >= end) break;
    if (c.start > cursor) out.push({ start: cursor, end: c.start });
    cursor = Math.max(cursor, c.end);
  }
  if (cursor < end) out.push({ start: cursor, end });
  return out;
}

/** [start, end) intersected with a sorted, disjoint list, in order. */
export function intersectIntervals(start: number, end: number, list: readonly Interval[]): Interval[] {
  const out: Interval[] = [];
  for (let i = firstEndingAfter(list, start); i < list.length; i++) {
    const c = list[i]!;
    if (c.start >= end) break;
    const s = Math.max(start, c.start);
    const e = Math.min(end, c.end);
    if (e > s) out.push({ start: s, end: e });
  }
  return out;
}
