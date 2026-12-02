// Optional calendar-engine functions Stream B is adding (sprint 2). The UI feature-
// detects them so it compiles and works against today's @synclife/calendar-engine;
// when they appear, Together Time and calendar export switch over automatically.
//
// INTEGRATION SEAM (lead): the shapes below are what the UI calls (proposal ui-005).
// If Stream B lands different signatures, adapt them here; nothing else changes.
//   findNextTogetherWindow(input: AvailabilityInput, after: Instant): FreeWindow | null
//   rankTogetherWindows(input: AvailabilityInput, options?: { limit?: number }): FreeWindow[]
//   exportIcs(input: { calendar: Calendar; events: CalendarEvent[]; generatedAt: Instant }): string
// Every result is checked before use; anything unexpected falls back to the UI's
// current behaviour (windows from calculateAvailability), so a mismatch cannot break a screen.
import * as calendarEngine from '@synclife/calendar-engine';
import type { AvailabilityInput, Calendar, CalendarEvent, FreeWindow, Instant } from '@synclife/contracts';

export interface EngineExtras {
  findNextTogetherWindow?: (input: AvailabilityInput, after: Instant) => FreeWindow | null;
  rankTogetherWindows?: (input: AvailabilityInput, options?: { limit?: number }) => FreeWindow[];
  exportIcs?: (input: { calendar: Calendar; events: CalendarEvent[]; generatedAt: Instant }) => string;
}

const NAMES: (keyof EngineExtras)[] = ['findNextTogetherWindow', 'rankTogetherWindows', 'exportIcs'];
let override: EngineExtras | null = null;

/** Tests (or the lead, temporarily) can supply implementations explicitly. */
export function setEngineExtras(extras: EngineExtras | null): void {
  override = extras;
}

export function engineExtras(): EngineExtras {
  if (override) return override;
  const exports = calendarEngine as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const name of NAMES) if (typeof exports[name] === 'function') out[name] = exports[name];
  return out as EngineExtras;
}

/** A well-formed engine window (instants parse, end after start). */
export function isWindow(w: unknown): w is FreeWindow {
  if (!w || typeof w !== 'object') return false;
  const x = w as FreeWindow;
  const s = Date.parse(x.start);
  const e = Date.parse(x.end);
  return Number.isFinite(s) && Number.isFinite(e) && e > s && typeof x.minutes === 'number' && !!x.startReason && !!x.endReason;
}

/** Calls an optional engine function; any throw counts as "not available". */
export function tryEngine<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}
