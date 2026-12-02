// Household, calendar and event model (contract v0.1).
import type {
  BatchId,
  CalendarId,
  EventId,
  HexColor,
  HouseholdId,
  IanaZone,
  Instant,
  LocalDate,
  UserId,
} from './primitives';

export interface Household {
  id: HouseholdId;
  name: string;
  /** Exactly two members. Membership is resolved from server identity, never from caller-supplied roles. */
  memberIds: [UserId, UserId];
  createdAt: Instant;
}

export interface Member {
  userId: UserId;
  householdId: HouseholdId;
  displayName: string;
  initials: string;
}

export type CalendarKind = 'work' | 'family';

interface CalendarBase {
  id: CalendarId;
  householdId: HouseholdId;
  name: string;
  color: HexColor;
  revision: number;
  createdAt: Instant;
  updatedAt: Instant;
}

/** Owned by exactly one partner; both can read; only the owner can write or import. */
export interface WorkCalendar extends CalendarBase {
  kind: 'work';
  ownerId: UserId;
}

/** Jointly writable by both partners. */
export interface FamilyCalendar extends CalendarBase {
  kind: 'family';
  ownerId: null;
}

export type Calendar = WorkCalendar | FamilyCalendar;

/**
 * v0.2 (ui-004): `rest` marks a rota rest day. A **rota day marker** is an all-day
 * event on a work calendar with kind `rest` (rest day) or `leave` (annual leave)
 * and the template's code in `shiftCode`. Markers never block availability and
 * never count towards work hours.
 */
export type EventKind =
  | 'shift'
  | 'rest'
  | 'work'
  | 'meeting'
  | 'appointment'
  | 'social'
  | 'household'
  | 'holiday'
  | 'birthday'
  | 'leave'
  | 'reminder'
  | 'other';

export type Weekday = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';

/**
 * RRULE subset. Dates are local to the event's zone. Semantics (v0.2, engine-002,
 * RFC 5545): the event's own start is always the first instance and counts towards
 * `count`; `count` applies before `exceptions`; weeks start on Monday; monthly rules
 * on a day some months lack skip those months; `byWeekday` limits daily rules and
 * expands weekly/monthly/yearly rules; instances keep the series' local wall-clock
 * start and end in its zone (a time in a DST gap moves forward, an ambiguous time
 * takes the earlier instant). Ordinal weekdays are not supported.
 */
export interface Recurrence {
  freq: 'daily' | 'weekly' | 'monthly' | 'yearly';
  /** >= 1 */
  interval: number;
  byWeekday?: Weekday[];
  /** Total occurrences, including the first. Mutually exclusive with `until`. */
  count?: number;
  /** Last date an occurrence may start on (inclusive, local). */
  until?: LocalDate;
  /** Occurrence start dates (local) that are cancelled. */
  exceptions?: LocalDate[];
}

/** Links a modified occurrence to its series. The series' exception list must contain `originalStartDate`. */
export interface RecurrenceLink {
  seriesId: EventId;
  originalStartDate: LocalDate;
}

/** Where an event came from (used for duplicate detection and undo of rota imports). */
export interface EventSource {
  /** v0.3: 'ics-import' for events read from an .ics file (importBatchId groups one import; the fingerprint hashes the file, never its content). */
  type: 'manual' | 'rota-import' | 'ics-import';
  importBatchId?: BatchId;
  /** Stable fingerprint of the source document. */
  sourceFingerprint?: string;
}

interface EventBase {
  id: EventId;
  householdId: HouseholdId;
  calendarId: CalendarId;
  title: string;
  kind: EventKind;
  location?: string;
  notes?: string;
  /** Unpaid break inside the event, in minutes. */
  breakMinutes?: number;
  /** Employer shift code (e.g. "E", "N") for shift events. */
  shiftCode?: string;
  recurrence?: Recurrence;
  recurrenceOf?: RecurrenceLink;
  source?: EventSource;
  /**
   * v0.3 (review 02, ISS-060): the calendar's owner explicitly confirmed that this leave replaces
   * the work recorded on these days. Read only on an all-day `leave` event on a work calendar;
   * ignored everywhere else. Absent or false: work recorded on those days stays busy. Never
   * inferred (by rota import or anything else). Unknown rota coverage stays unknown regardless.
   */
  leaveCoversWork?: boolean;
  /** Monotonic per event; required for optimistic concurrency. Starts at 1. */
  revision: number;
  createdBy: UserId;
  updatedBy: UserId;
  createdAt: Instant;
  updatedAt: Instant;
  /** Tombstone: set when deleted. Deleted events are still returned to sync clients. */
  deletedAt?: Instant;
}

/** Start/end are UTC instants; `zone` is the zone the event was planned in (for display, DST and recurrence). */
export interface TimedEvent extends EventBase {
  timing: 'timed';
  start: Instant;
  end: Instant;
  zone: IanaZone;
}

/** Whole local days: `startDate` inclusive, `endDate` exclusive. */
export interface AllDayEvent extends EventBase {
  timing: 'all-day';
  startDate: LocalDate;
  endDate: LocalDate;
  zone: IanaZone;
}

export type CalendarEvent = TimedEvent | AllDayEvent;

/** Fields the server/repository owns. Clients never set these directly. */
export type ServerManagedField = 'householdId' | 'revision' | 'createdBy' | 'updatedBy' | 'createdAt' | 'updatedAt' | 'deletedAt';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** What a client sends to create an event. The client generates `id` (UUID) so retries are idempotent. */
export type EventDraft = DistributiveOmit<CalendarEvent, ServerManagedField>;

/** v0.2 (sync-001): optional fields a patch may clear by sending `null`. v0.3 adds `leaveCoversWork`. */
export const CLEARABLE_EVENT_FIELDS = ['location', 'notes', 'breakMinutes', 'shiftCode', 'recurrence', 'recurrenceOf', 'source', 'leaveCoversWork'] as const;
export type ClearableEventField = (typeof CLEARABLE_EVENT_FIELDS)[number];

type PatchOf<T> = { [K in keyof T]?: K extends ClearableEventField ? T[K] | null : T[K] };

/**
 * Changes to an existing event. `timing` may change (timed <-> all-day) only by
 * supplying the full timing fields. v0.2: `null` clears a clearable optional field
 * (wire and in-process alike); `undefined` or an absent key means "unchanged".
 */
export type EventPatch = PatchOf<DistributiveOmit<CalendarEvent, ServerManagedField | 'id' | 'calendarId'>>;

/** A single expanded occurrence produced by the calendar engine. */
export interface Occurrence {
  eventId: EventId;
  /** Set when this occurrence comes from a recurring series. */
  seriesId?: EventId;
  calendarId: CalendarId;
  title: string;
  kind: EventKind;
  allDay: boolean;
  /** For all-day occurrences these are local midnights converted with the event zone. */
  start: Instant;
  end: Instant;
  zone: IanaZone;
  /** Local start date of this occurrence in its zone. */
  occurrenceDate: LocalDate;
  /** v0.3 (ISS-060): copied from the event by `expandEvents`, only when true. See `CalendarEvent.leaveCoversWork`. */
  leaveCoversWork?: boolean;
  breakMinutes?: number;
  shiftCode?: string;
  location?: string;
}
