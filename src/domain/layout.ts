// Time-grid layout: clips events to a day and assigns side-by-side columns to
// overlapping events (used by Week and Day views).
import { addDays, minutesOfDay, startOfDay } from './dates';
import type { CalEvent } from './types';

export interface Segment {
  event: CalEvent;
  /** Minutes after midnight, clipped to the day. */
  top: number;
  bottom: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
  col: number;
  cols: number;
}

export function segmentsForDay(events: CalEvent[], day: Date): Segment[] {
  const dayStart = startOfDay(day);
  const dayEnd = addDays(dayStart, 1);
  const segs: Segment[] = [];
  for (const e of events) {
    if (e.allDay || !(e.start < dayEnd && e.end > dayStart)) continue;
    const s = e.start < dayStart ? dayStart : e.start;
    const en = e.end > dayEnd ? dayEnd : e.end;
    segs.push({
      event: e,
      top: minutesOfDay(s),
      bottom: en.getTime() === dayEnd.getTime() ? 1440 : minutesOfDay(en),
      continuesBefore: e.start < dayStart,
      continuesAfter: e.end > dayEnd,
      col: 0,
      cols: 1,
    });
  }
  return layoutColumns(segs);
}

export function layoutColumns(segs: Segment[]): Segment[] {
  const sorted = [...segs].sort((a, b) => a.top - b.top || b.bottom - b.top - (a.bottom - a.top));
  let cluster: Segment[] = [];
  let clusterEnd = -1;
  let columnsEnd: number[] = [];
  const flush = () => {
    const cols = columnsEnd.length || 1;
    for (const s of cluster) s.cols = cols;
    cluster = [];
    columnsEnd = [];
  };
  for (const s of sorted) {
    if (s.top >= clusterEnd && cluster.length > 0) flush();
    let col = columnsEnd.findIndex((end) => end <= s.top);
    if (col === -1) {
      col = columnsEnd.length;
      columnsEnd.push(s.bottom);
    } else columnsEnd[col] = s.bottom;
    s.col = col;
    cluster.push(s);
    clusterEnd = Math.max(clusterEnd, s.bottom);
  }
  flush();
  return sorted;
}
