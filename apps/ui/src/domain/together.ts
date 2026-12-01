// Together Time (prototype logic for the Phase 1 dashboard mock).
// Subtracts both partners' work, shared family events and optional commute/rest
// buffers from user-defined waking hours. Days without rota coverage are UNKNOWN,
// never assumed free (docs/SPECIFICATION.md, Smart features). Suggestions only;
// nothing is ever booked automatically.
import { addDays, atTime, formatTime, startOfDay, diffMinutes, overlaps } from './dates';
import type { CalEvent, CalendarId, Member, TogetherSettings, UserId } from './types';

export interface BusyBlock {
  start: Date;
  end: Date;
  who: UserId | 'family';
  /** Shown when a free window ends because this block begins. */
  startReason: string;
  /** Shown when a free window starts because this block finished. */
  endReason: string;
}

export interface FreeWindow {
  start: Date;
  end: Date;
  minutes: number;
  startReason: string;
  endReason: string;
}

export type DayStatus = 'good' | 'limited' | 'none' | 'unknown';

export interface DayAvailability {
  day: Date;
  status: DayStatus;
  windows: FreeWindow[];
  busy: BusyBlock[];
  unknownFor: UserId[];
  totalFreeMinutes: number;
}

/** Last local day each partner's work schedule is known for (null = open-ended pattern). */
export type Coverage = Record<UserId, Date | null>;

const WORK_CALENDAR: Record<UserId, CalendarId> = { jamie: 'jamie-work', sam: 'sam-work' };

function isOvernight(e: CalEvent): boolean {
  return startOfDay(e.start).getTime() !== startOfDay(e.end).getTime() && !(e.end.getHours() === 0 && e.end.getMinutes() === 0);
}

function needsTravel(e: CalEvent): boolean {
  if (e.type === 'shift') return true;
  if (e.type === 'work') return !/remote|home/i.test(e.location ?? '');
  return false;
}

export function buildBusyBlocks(
  events: CalEvent[],
  members: Record<UserId, Member>,
  settings: TogetherSettings,
): BusyBlock[] {
  const blocks: BusyBlock[] = [];
  for (const e of events) {
    if (e.allDay) continue; // all-day markers (birthdays, leave) do not block time
    if (e.calendarId === 'family') {
      blocks.push({
        start: e.start,
        end: e.end,
        who: 'family',
        startReason: `Family plan “${e.title}” at ${formatTime(e.start)}`,
        endReason: `After family plan “${e.title}” (${formatTime(e.end)})`,
      });
      continue;
    }
    const who: UserId = e.calendarId === 'jamie-work' ? 'jamie' : 'sam';
    const name = members[who].name;
    const travel = needsTravel(e) ? settings.commuteMinutes : 0;
    const rest = e.type === 'shift' && isOvernight(e) ? settings.restAfterNightMinutes : 0;
    const start = new Date(e.start.getTime() - travel * 60_000);
    const end = new Date(e.end.getTime() + (travel + rest) * 60_000);
    const travelNote = travel ? ` (−${travel} min travel)` : '';
    const afterNote = rest
      ? ` (+${travel ? `${travel} min travel, ` : ''}${Math.round(rest / 60)} h rest after nights)`
      : travel
        ? ` (+${travel} min travel)`
        : '';
    blocks.push({
      start,
      end,
      who,
      startReason: `${name}’s ${e.title} starts ${formatTime(e.start)}${travelNote}`,
      endReason: `${name}’s ${e.title} ends ${formatTime(e.end)}${afterNote}`,
    });
  }
  return blocks.sort((a, b) => a.start.getTime() - b.start.getTime() || a.end.getTime() - b.end.getTime());
}

export function computeDay(
  day: Date,
  events: CalEvent[],
  members: Record<UserId, Member>,
  settings: TogetherSettings,
  coverage: Coverage,
): DayAvailability {
  const d = startOfDay(day);
  const unknownFor = (Object.keys(coverage) as UserId[]).filter((u) => {
    const until = coverage[u];
    return until !== null && d > startOfDay(until);
  });

  const wakeStart = atTime(d, settings.wakeStart);
  const wakeEnd = atTime(d, settings.wakeEnd);
  const relevant = events.filter(
    (e) =>
      (e.calendarId === 'family' || e.calendarId === WORK_CALENDAR.jamie || e.calendarId === WORK_CALENDAR.sam) &&
      overlaps(e, { start: addDays(d, -1), end: addDays(d, 2) }),
  );
  const busy = buildBusyBlocks(relevant, members, settings).filter((b) =>
    overlaps(b, { start: wakeStart, end: wakeEnd }),
  );

  if (unknownFor.length > 0) {
    return { day: d, status: 'unknown', windows: [], busy, unknownFor, totalFreeMinutes: 0 };
  }

  const windows: FreeWindow[] = [];
  let cursor = wakeStart;
  let cursorReason = `Waking hours start ${formatTime(wakeStart)}`;
  const push = (end: Date, endReason: string) => {
    const minutes = diffMinutes(cursor, end);
    if (minutes >= settings.minWindowMinutes) {
      windows.push({ start: cursor, end, minutes, startReason: cursorReason, endReason });
    }
  };
  for (const b of busy) {
    if (b.start > cursor) push(b.start < wakeEnd ? b.start : wakeEnd, b.startReason);
    if (b.end > cursor) {
      cursor = b.end;
      cursorReason = b.endReason;
    }
    if (cursor >= wakeEnd) break;
  }
  if (cursor < wakeEnd) push(wakeEnd, `Waking hours end ${formatTime(wakeEnd)}`);

  const totalFreeMinutes = windows.reduce((sum, w) => sum + w.minutes, 0);
  const status: DayStatus = totalFreeMinutes >= 180 ? 'good' : totalFreeMinutes > 0 ? 'limited' : 'none';
  return { day: d, status, windows, busy, unknownFor, totalFreeMinutes };
}

export function computeRange(
  from: Date,
  days: number,
  events: CalEvent[],
  members: Record<UserId, Member>,
  settings: TogetherSettings,
  coverage: Coverage,
): DayAvailability[] {
  return Array.from({ length: days }, (_, i) => computeDay(addDays(startOfDay(from), i), events, members, settings, coverage));
}

/** Free windows that have not finished yet, in time order. */
export function upcomingWindows(range: DayAvailability[], now: Date, limit: number): FreeWindow[] {
  return range
    .flatMap((d) => d.windows)
    .filter((w) => w.end > now)
    .map((w) => (w.start < now ? { ...w, start: now, minutes: diffMinutes(now, w.end), startReason: 'Free from now' } : w))
    .filter((w) => w.minutes >= 30)
    .slice(0, limit);
}
