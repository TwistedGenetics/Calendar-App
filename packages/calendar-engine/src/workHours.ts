// calculateWorkHours: totals for one work calendar over a window.
import type { CalendarId, EventKind, Occurrence, TimeWindow, WorkHours } from '@synclife/contracts';
import { MS_MINUTE, parseInstant } from './civil';
import { WORK_KINDS } from './kinds';

/**
 * Counts timed occurrences of `calendarId` whose kind is in `options.kinds`
 * (default `shift` and `work`) and whose start lies in [window.start, window.end).
 * Each is counted whole in the window where it starts, so an overnight shift is
 * counted once. Durations are elapsed time between the UTC instants, so DST
 * nights are 9 h / 11 h, not the nominal 10 h. Breaks are capped at the
 * occurrence length; worked = total - breaks. Duplicate occurrences (same eventId
 * and start) count once.
 * All-day occurrences never count, whatever `kinds` says, so rota day markers
 * (all-day `rest`/`leave`) never count as work. An empty `kinds` counts nothing.
 * Throws RangeError on a malformed window or a `kinds` that is not an array.
 */
export function calculateWorkHours(occurrences: Occurrence[], calendarId: CalendarId, window: TimeWindow, options?: { kinds?: EventKind[] }): WorkHours {
  const ws = parseInstant(window?.start);
  const we = parseInstant(window?.end);
  if (ws === null || we === null) throw new RangeError('calculateWorkHours: window.start and window.end must be ISO 8601 UTC instants');
  const requested = options?.kinds;
  if (requested !== undefined && !Array.isArray(requested)) throw new RangeError('calculateWorkHours: options.kinds must be an array of event kinds');
  const kinds: ReadonlySet<EventKind> = requested === undefined ? WORK_KINDS : new Set(requested);
  const seen = new Set<string>();
  let count = 0;
  let totalMinutes = 0;
  let breakMinutes = 0;
  for (const o of occurrences) {
    if (o.calendarId !== calendarId || o.allDay || !kinds.has(o.kind)) continue;
    const s = Date.parse(o.start);
    const e = Date.parse(o.end);
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s || s < ws || s >= we) continue;
    const key = `${o.eventId}|${s}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const minutes = (e - s) / MS_MINUTE;
    const brk = Math.min(Math.max(Number.isFinite(o.breakMinutes) ? (o.breakMinutes as number) : 0, 0), minutes);
    count++;
    totalMinutes += minutes;
    breakMinutes += brk;
  }
  return { calendarId, count, totalMinutes, breakMinutes, workedMinutes: totalMinutes - breakMinutes };
}
