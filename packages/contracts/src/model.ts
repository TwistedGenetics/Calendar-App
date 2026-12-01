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

export type EventKind =
  | 'shift'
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

/** RRULE subset. Dates are local to the event's zone. */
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
  type: 'manual' | 'rota-import';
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

/** Changes to an existing event. `timing` may change (timed <-> all-day) only by supplying the full timing fields. */
export type EventPatch = Partial<DistributiveOmit<CalendarEvent, ServerManagedField | 'id' | 'calendarId'>>;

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
  breakMinutes?: number;
  shiftCode?: string;
  location?: string;
}
