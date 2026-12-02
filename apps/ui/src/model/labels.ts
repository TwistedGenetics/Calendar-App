// How events are worded on screen, following the owner's mockup:
//   month blocks   "Jamie – Day" / "08:00 – 16:00",  "Family" / "Cinema 19:00",  "Sam – OFF"
//   lists          "Jamie – Day Shift" · "Family – Cinema"
// Work-calendar events are prefixed with the owner's name, family events with the
// calendar's name, so who an event belongs to never depends on colour alone.
import { formatTime, formatTimeRange } from '../domain/dates';
import type { CalEvent, CalendarDef, Member, UserId } from '../domain/types';

export interface EventLabel {
  /** First line of a month block (bold). */
  line1: string;
  /** Second line of a month block, or null for single-line blocks ("Sam – OFF"). */
  line2: string | null;
  /** One-line title for lists, cards and dialogs. */
  list: string;
}

/** "08:00 – 16:00" without the "(+1)" overnight suffix (compact blocks; the full label says "next day"). */
export function compactTimeRange(start: Date, end: Date): string {
  return formatTimeRange(start, end).replace(/ \(\+\d+\)$/, '');
}

export function eventLabel(e: Pick<CalEvent, 'title' | 'type' | 'allDay' | 'shiftCode' | 'start' | 'end'>, cal: CalendarDef, members: Record<UserId, Member>): EventLabel {
  if (cal.kind === 'work' && cal.ownerId) {
    const owner = members[cal.ownerId].name;
    if (e.shiftCode === 'OFF') return { line1: `${owner} – OFF`, line2: null, list: `${owner} – OFF` };
    const short = e.type === 'shift' ? e.title.replace(/\s+shift$/i, '') : e.title;
    return {
      line1: `${owner} – ${short}`,
      line2: e.allDay ? null : compactTimeRange(e.start, e.end),
      list: `${owner} – ${e.title}`,
    };
  }
  return {
    line1: cal.name,
    line2: e.allDay ? e.title : `${e.title} ${formatTime(e.start)}`,
    list: `${cal.name} – ${e.title}`,
  };
}
