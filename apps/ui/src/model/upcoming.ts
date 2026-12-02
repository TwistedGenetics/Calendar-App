// "Upcoming (Next 7 Days)": events that have not finished and start before the end
// of the seventh day from today, in time order (the right rail and mobile agenda).
import { addDays, startOfDay } from '../domain/dates';
import type { CalEvent } from '../domain/types';

export function upcomingEvents(events: CalEvent[], now: Date, days: number, limit: number): CalEvent[] {
  const horizon = addDays(startOfDay(now), days);
  return events
    .filter((e) => e.end > now && e.start < horizon)
    .sort((a, b) => a.start.getTime() - b.start.getTime())
    .slice(0, limit);
}
