// @synclife/calendar-engine - Stream B. Pure functions only: no network, no clock
// (callers pass "now"), no mutation of inputs, deterministic for the shared fixtures.
// See docs/engine/REPORT.md for API notes, algorithms and the DST approach.
import type { CalendarEngine } from '@synclife/contracts';
import { calculateAvailability } from './availability';
import { detectClashes } from './clashes';
import { expandEvents } from './expand';
import { resolveLocalDateTime } from './resolve';
import { validateEvent } from './validate';
import { calculateWorkHours } from './workHours';

export { calculateAvailability, calculateWorkHours, detectClashes, expandEvents, resolveLocalDateTime, validateEvent };
export { GOOD_DAY_MINUTES, MAX_AVAILABILITY_DAYS } from './availability';
export { MAX_OCCURRENCES_PER_SERIES } from './expand';
export { LIMITS } from './validate';
export { WORK_KINDS } from './kinds';

/** Kept from the baseline skeleton for compatibility; nothing throws it any more. */
export class NotImplementedError extends Error {
  override name = 'NotImplementedError';
}

export const engine: CalendarEngine = {
  validateEvent,
  resolveLocalDateTime,
  expandEvents,
  detectClashes,
  calculateAvailability,
  calculateWorkHours,
};
