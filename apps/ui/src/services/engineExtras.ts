// Together Time ranking and calendar export, from @synclife/calendar-engine (sprint 2).
//
// The UI calls the small shapes below (proposal ui-005). The engine's own API is
// richer, so engineExtras() adapts it here and nothing else in the UI needs to know:
//   findNextTogetherWindow(input, after, options?) -> { status: 'found' | 'unknown' | 'none', ... }
//     'found' -> its window; 'unknown' and 'none' -> null (an unknown rota is never free).
//   rankTogetherWindows(days, preferences?) -> RankedWindow[] (preference order; see
//     rankWithEnginePreferences: not wired to the "Longest windows" panel)
//   exportCalendarIcs(calendar, events, options?) -> { text, eventCount, skipped }
// Every result is still checked before use (isWindow, the iCalendar envelope), and any
// throw falls back to the windows from calculateAvailability, so a bad result cannot
// break a screen. Tests can supply their own implementations with setEngineExtras().
import { calculateAvailability, exportCalendarIcs, findNextTogetherWindow, rankTogetherWindows } from '@synclife/calendar-engine';
import type { AvailabilityInput, Calendar, CalendarEvent, FreeWindow, Instant } from '@synclife/contracts';

export interface EngineExtras {
  findNextTogetherWindow?: (input: AvailabilityInput, after: Instant) => FreeWindow | null;
  rankTogetherWindows?: (input: AvailabilityInput, options?: { limit?: number }) => FreeWindow[];
  exportIcs?: (input: { calendar: Calendar; events: CalendarEvent[]; generatedAt: Instant }) => string;
}

/**
 * The engine's preference ranking (weekends and evenings score higher). NOT used by the
 * approved "Longest windows" panel, which lists the longest windows: putting a 5 h
 * Saturday above a 14 h weekday under that heading would change what the approved
 * screen means. Whether to show a "Best times" ranking is an owner decision (ISSUES).
 */
export function rankWithEnginePreferences(input: AvailabilityInput, options?: { limit?: number }): FreeWindow[] {
  const ranked = rankTogetherWindows(calculateAvailability(input), { zone: input.zone, minMinutes: input.rules?.minWindowMinutes });
  return options?.limit === undefined ? ranked : ranked.slice(0, Math.max(0, options.limit));
}

/** The engine's functions in the shapes the UI calls. */
export const ENGINE_EXTRAS: EngineExtras = {
  findNextTogetherWindow(input, after) {
    const result = findNextTogetherWindow(input, after);
    return result.status === 'found' ? result.window : null;
  },
  exportIcs({ calendar, events }) {
    // The engine stamps DTSTAMP itself; generatedAt is part of the UI's call shape only.
    return exportCalendarIcs(calendar, events).text;
  },
};

let override: EngineExtras | null = null;

/** Tests can supply implementations explicitly (null restores the engine's). */
export function setEngineExtras(extras: EngineExtras | null): void {
  override = extras;
}

export function engineExtras(): EngineExtras {
  return override ?? ENGINE_EXTRAS;
}

/** A well-formed engine window (instants parse, end after start). */
export function isWindow(w: unknown): w is FreeWindow {
  if (!w || typeof w !== 'object') return false;
  const x = w as FreeWindow;
  const s = Date.parse(x.start);
  const e = Date.parse(x.end);
  return Number.isFinite(s) && Number.isFinite(e) && e > s && typeof x.minutes === 'number' && !!x.startReason && !!x.endReason;
}

/** Calls an engine function; any throw counts as "not available". */
export function tryEngine<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}
