// @synclife/calendar-engine - Stream B. Pure functions only: no network, no clock
// (callers pass "now"), no mutation of inputs, deterministic for the shared fixtures.
// See docs/engine/REPORT.md for API notes, algorithms and the DST approach.
// Implements CalendarEngineV3 (contract v0.3). The types of the sprint 2/3
// functions now live in @synclife/contracts; they are re-exported here so that
// `import type { RankedWindow } from '@synclife/calendar-engine'` keeps working.
import type { CalendarEngineV3 } from '@synclife/contracts';
import { calculateAvailability, explainAbsences } from './availability';
import { detectClashes } from './clashes';
import { expandEvents, expandEventsDetailed } from './expand';
import { exportCalendarIcs } from './ics/export';
import { importIcs } from './ics/import';
import { detectShiftPattern, projectPattern } from './pattern';
import { resolveLocalDateTime } from './resolve';
import { findNextTogetherWindow, rankTogetherWindows } from './together';
import { validateEvent } from './validate';
import { calculateWorkHours } from './workHours';

export { calculateAvailability, calculateWorkHours, detectClashes, expandEvents, expandEventsDetailed, resolveLocalDateTime, validateEvent };
export { GOOD_DAY_MINUTES, MAX_AVAILABILITY_DAYS, explainAbsences } from './availability';
export { MAX_OCCURRENCES_PER_SERIES } from './expand';
export { LIMITS } from './validate';
export { ABSENCE_KINDS, WORK_KINDS } from './kinds';

/** Kept from the baseline skeleton for compatibility; nothing throws it any more. */
export class NotImplementedError extends Error {
  override name = 'NotImplementedError';
}

/** The contract v0.3 engine (a CalendarEngineV2 and CalendarEngine as well, so earlier callers keep working). */
export const engine: CalendarEngineV3 = {
  validateEvent,
  resolveLocalDateTime,
  expandEvents,
  expandEventsDetailed,
  detectClashes,
  calculateAvailability,
  calculateWorkHours,
  findNextTogetherWindow,
  rankTogetherWindows,
  exportCalendarIcs,
  importIcs,
  detectShiftPattern,
  projectPattern,
  explainAbsences,
};

export { findNextTogetherWindow, rankTogetherWindows } from './together';
export { exportCalendarIcs, DEFAULT_PROD_ID } from './ics/export';
export { importIcs, MAX_ICS_LENGTH } from './ics/import';
export { stableUuid } from './ids';
export { detectShiftPattern, projectPattern } from './pattern';

// Compatibility re-exports (types moved to @synclife/contracts in v0.3).
export type {
  AbsenceEffect,
  DetectOptions,
  FindNextOptions,
  IcsExportOptions,
  IcsExportResult,
  IcsImportOptions,
  IcsImportResult,
  IcsIssue,
  IcsIssueCode,
  NextTogetherResult,
  PatternDay,
  PatternDetection,
  PatternShift,
  PredictedShift,
  ProjectOptions,
  Projection,
  RankedWindow,
  ShiftPattern,
  TogetherPreferences,
  TogetherReason,
} from '@synclife/contracts';
