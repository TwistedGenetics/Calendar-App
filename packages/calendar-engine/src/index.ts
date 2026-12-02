// @synclife/calendar-engine - Stream B. Pure functions only: no network, no clock
// (callers pass "now"), no mutation of inputs, deterministic for the shared fixtures.
// See docs/engine/REPORT.md for API notes, algorithms and the DST approach.
import type { CalendarEngineV2 } from '@synclife/contracts';
import { calculateAvailability } from './availability';
import { detectClashes } from './clashes';
import { expandEvents, expandEventsDetailed } from './expand';
import { resolveLocalDateTime } from './resolve';
import { validateEvent } from './validate';
import { calculateWorkHours } from './workHours';

export { calculateAvailability, calculateWorkHours, detectClashes, expandEvents, expandEventsDetailed, resolveLocalDateTime, validateEvent };
export { GOOD_DAY_MINUTES, MAX_AVAILABILITY_DAYS, explainAbsences } from './availability';
export type { AbsenceEffect } from './availability';
export { MAX_OCCURRENCES_PER_SERIES } from './expand';
export { LIMITS } from './validate';
export { ABSENCE_KINDS, WORK_KINDS } from './kinds';

/** Kept from the baseline skeleton for compatibility; nothing throws it any more. */
export class NotImplementedError extends Error {
  override name = 'NotImplementedError';
}

/** The contract v0.2 engine (a CalendarEngine as well, so v0.1 callers keep working). */
export const engine: CalendarEngineV2 = {
  validateEvent,
  resolveLocalDateTime,
  expandEvents,
  expandEventsDetailed,
  detectClashes,
  calculateAvailability,
  calculateWorkHours,
};

export { findNextTogetherWindow, rankTogetherWindows } from './together';
export type { FindNextOptions, NextTogetherResult, RankedWindow, TogetherPreferences, TogetherReason } from './together';

export { exportCalendarIcs, DEFAULT_PROD_ID } from './ics/export';
export type { IcsExportOptions, IcsExportResult } from './ics/export';
export { importIcs, MAX_ICS_LENGTH } from './ics/import';
export type { IcsImportOptions, IcsImportResult, IcsIssue, IcsIssueCode } from './ics/import';
export { stableUuid } from './ids';

export { detectShiftPattern, projectPattern } from './pattern';
export type { DetectOptions, PatternDay, PatternDetection, PatternShift, PredictedShift, ProjectOptions, Projection, ShiftPattern } from './pattern';
