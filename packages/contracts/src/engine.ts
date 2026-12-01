// Calendar engine contract (implemented by packages/calendar-engine as pure,
// deterministic functions with no network or clock access - "now" is always passed in).
import type { Calendar, CalendarEvent, EventDraft, Occurrence } from './model';
import type { CalendarId, DateRange, EventId, IanaZone, Instant, LocalDate, LocalTime, TimeWindow, UserId } from './primitives';

export interface ValidationIssue {
  path: string;
  code:
    | 'end_before_start'
    | 'invalid_zone'
    | 'invalid_date'
    | 'invalid_time'
    | 'invalid_recurrence'
    | 'unknown_calendar'
    | 'not_owner'
    | 'too_long'
    | 'invalid_value';
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  issues: ValidationIssue[];
}

/** How to resolve wall-clock times that DST makes ambiguous (fall back) or non-existent (spring forward). */
export interface DstPolicy {
  ambiguous: 'earlier' | 'later' | 'reject';
  nonexistent: 'shift-forward' | 'reject';
}

export type LocalResolution =
  | { ok: true; instant: Instant; adjusted: boolean }
  | { ok: false; reason: 'ambiguous'; candidates: [Instant, Instant] }
  | { ok: false; reason: 'nonexistent' }
  | { ok: false; reason: 'invalid' };

export interface Clash {
  a: Occurrence;
  b: Occurrence;
  overlapMinutes: number;
}

export interface AvailabilityRules {
  /** Waking/availability hours each day, local to `zone`. */
  wakeStart: LocalTime;
  wakeEnd: LocalTime;
  /** Added before and after on-site work (not for events whose location matches `travelExemptPattern`). */
  travelMinutes: number;
  /** Rest added after shifts that end on a later local day than they start. */
  restAfterNightMinutes: number;
  /** Windows shorter than this are not suggested. */
  minWindowMinutes: number;
  /** Case-insensitive regex source, e.g. "remote|home". */
  travelExemptPattern?: string;
}

/** Known rota coverage per partner. Days after `knownUntil` are UNKNOWN, never free. null = always known. */
export interface RotaCoverage {
  userId: UserId;
  knownUntil: LocalDate | null;
}

export interface AvailabilityInput {
  range: DateRange;
  zone: IanaZone;
  occurrences: Occurrence[];
  calendars: Calendar[];
  coverage: RotaCoverage[];
  rules: AvailabilityRules;
}

/** Structured reasons; the UI turns them into words. */
export type WindowReason =
  | { code: 'wake-start'; at: LocalTime }
  | { code: 'wake-end'; at: LocalTime }
  | { code: 'event-ends'; eventId: EventId; calendarId: CalendarId; userId: UserId | null; travelMinutes: number; restMinutes: number }
  | { code: 'event-starts'; eventId: EventId; calendarId: CalendarId; userId: UserId | null; travelMinutes: number };

export interface FreeWindow {
  start: Instant;
  end: Instant;
  minutes: number;
  startReason: WindowReason;
  endReason: WindowReason;
}

export interface BusyBlock {
  start: Instant;
  end: Instant;
  /** null = family (shared) plan. */
  userId: UserId | null;
  eventId: EventId;
  calendarId: CalendarId;
}

export interface DayAvailability {
  date: LocalDate;
  status: 'good' | 'limited' | 'none' | 'unknown';
  unknownFor: UserId[];
  windows: FreeWindow[];
  busy: BusyBlock[];
  totalFreeMinutes: number;
}

export interface WorkHours {
  calendarId: CalendarId;
  count: number;
  totalMinutes: number;
  breakMinutes: number;
  /** total - breaks */
  workedMinutes: number;
}

/** Function signatures every engine implementation must provide. */
export interface CalendarEngine {
  validateEvent(event: CalendarEvent | EventDraft, ctx: { calendars: Calendar[]; actingUserId?: UserId }): ValidationResult;
  resolveLocalDateTime(date: LocalDate, time: LocalTime, zone: IanaZone, policy: DstPolicy): LocalResolution;
  /** Expands events (recurring or not) into occurrences intersecting the window; skips tombstones and exceptions. */
  expandEvents(events: CalendarEvent[], window: TimeWindow): Occurrence[];
  detectClashes(occurrences: Occurrence[], options?: { ignoreAllDay?: boolean }): Clash[];
  calculateAvailability(input: AvailabilityInput): DayAvailability[];
  calculateWorkHours(occurrences: Occurrence[], calendarId: CalendarId, window: TimeWindow): WorkHours;
}

export const ENGINE_DEFAULT_RULES: AvailabilityRules = {
  wakeStart: '08:00',
  wakeEnd: '22:30',
  travelMinutes: 30,
  restAfterNightMinutes: 360,
  minWindowMinutes: 60,
  travelExemptPattern: 'remote|home',
};

export const DEFAULT_DST_POLICY: DstPolicy = { ambiguous: 'reject', nonexistent: 'reject' };

