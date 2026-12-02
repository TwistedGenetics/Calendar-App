// Calendar engine contract (implemented by packages/calendar-engine as pure,
// deterministic functions with no network or clock access - "now" is always passed in).
import type { Calendar, CalendarEvent, EventDraft, EventKind, Occurrence, Weekday } from './model';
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
  /**
   * Rest added after shifts that end on a later local day than they start. v0.3 (engine-004):
   * after `shift`/`work` time that ends on a later local day (in `AvailabilityInput.zone`) than
   * its occurrence began, once absences have been removed.
   */
  restAfterNightMinutes: number;
  /** Windows shorter than this are not suggested. */
  minWindowMinutes: number;
  /** Case-insensitive regex source, e.g. "remote|home". */
  travelExemptPattern?: string;
}

/**
 * Known rota coverage per partner. Days after `knownUntil` are UNKNOWN, never free. null = always known.
 * v0.2 semantics (engine-002): a work-calendar owner with no coverage entry (or an unparsable
 * `knownUntil`) is unknown on every day. Travel and rest buffers apply only to `shift` and `work`
 * occurrences on work calendars; "overnight" is judged in `AvailabilityInput.zone` (ending exactly
 * at local midnight is not overnight); busy blocks include their buffers; all-day occurrences,
 * including rota day markers, never block.
 *
 * v0.3 semantics (engine-004, ISS-043, ISS-060; conservative):
 * - A partner's rota is confirmed up to local midnight (in `AvailabilityInput.zone`) at the end of
 *   `knownUntil`. A day whose waking hours reach into anyone's unknown period is `unknown` for
 *   them: no windows, never free, whatever absences it contains.
 * - An absence is a `rest` or `leave` occurrence on a work calendar; the owner is the absent
 *   person. Absences are never inferred from titles or shift codes.
 * - Timed absence: its part inside the owner's confirmed coverage never blocks and removes its
 *   overlap from `shift`/`work` occurrences on the same calendar only; its part outside confirmed
 *   coverage is busy. Buffers are computed from the work that remains.
 * - All-day absence: never blocks. It frees work only when it is `leave` with
 *   `leaveCoversWork: true`: then every `shift`/`work` occurrence on the same calendar recorded on
 *   (starting on, in its own zone) one of the leave's dates that the owner's coverage confirms is
 *   removed whole, with its buffers. Otherwise work stays busy.
 */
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

/**
 * Structured reasons; the UI turns them into words.
 * v0.3 (engine-004, ISS-049), optional on `event-ends` / `event-starts`:
 * - `eventTime`: present only when the boundary is NOT the occurrence's own end / start, i.e. a
 *   work occurrence cut by an absence (or an absence's busy part cut at a coverage cut-off). It is
 *   the instant the remaining part ends / starts, before buffers. Absent: the occurrence's own
 *   end / start (v0.2 behaviour, unchanged output).
 * - `absenceEventId`: the absence whose trusted part made this boundary ("Office ends 13:00,
 *   leave from 13:00"). Set together with `eventTime`.
 */
export type WindowReason =
  | { code: 'wake-start'; at: LocalTime }
  | { code: 'wake-end'; at: LocalTime }
  | {
      code: 'event-ends';
      eventId: EventId;
      calendarId: CalendarId;
      userId: UserId | null;
      travelMinutes: number;
      restMinutes: number;
      eventTime?: Instant;
      absenceEventId?: EventId;
    }
  | { code: 'event-starts'; eventId: EventId; calendarId: CalendarId; userId: UserId | null; travelMinutes: number; eventTime?: Instant; absenceEventId?: EventId };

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
  /** v0.2 (optional): waking window as instants (correct on DST days). */
  wake?: { start: Instant; end: Instant };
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
  detectClashes(occurrences: Occurrence[], options?: ClashOptions): Clash[];
  calculateAvailability(input: AvailabilityInput): DayAvailability[];
  /** Counts occurrences whose start is in the window, whole (an overnight shift counts once). Default kinds: shift, work. */
  calculateWorkHours(occurrences: Occurrence[], calendarId: CalendarId, window: TimeWindow, options?: { kinds?: EventKind[] }): WorkHours;
}

/** `ignoreAllDay` defaults to false; clash warnings should pass true. */
export interface ClashOptions {
  ignoreAllDay?: boolean;
  sameCalendarOnly?: boolean;
  acrossCalendarsOnly?: boolean;
}

/** v0.2 (engine-001) */
export interface ExpandOptions {
  /** Per-series cap for this call; defaults to the engine's own limit. */
  maxPerSeries?: number;
}

export interface ExpansionResult {
  occurrences: Occurrence[];
  /** Series whose expansion hit the cap in this window. */
  truncated: EventId[];
}

export interface CalendarEngineV2 extends CalendarEngine {
  expandEventsDetailed(events: CalendarEvent[], window: TimeWindow, options?: ExpandOptions): ExpansionResult;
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

// ---------------------------------------------------------------------------
// v0.3 (sprint 4, item 5): CalendarEngineV3. The sprint 2/3 engine functions and
// their types, moved verbatim from packages/calendar-engine (engine-003, engine-004).
// ---------------------------------------------------------------------------

// Together Time suggestions: findNextTogetherWindow, rankTogetherWindows.
/** Preferences for ranking windows. Every field is optional. */
export interface TogetherPreferences {
  /** Zone used to judge evenings. Defaults to DEFAULT_ZONE; pass AvailabilityInput.zone. */
  zone?: IanaZone;
  /** Windows shorter than this are never suggested (default 60). */
  minMinutes?: number;
  /** Per-weekday overrides of `minMinutes`, for example `{ SA: 180, SU: 180 }`. */
  minMinutesByWeekday?: Partial<Record<Weekday, number>>;
  /** The length bonus grows linearly up to this many minutes (default 240). */
  idealMinutes?: number;
  /** Evening band, local wall clock (default 17:00 to 22:30; an end at or before the start is next day). */
  eveningStart?: LocalTime;
  eveningEnd?: LocalTime;
  /** Free evening minutes that earn the full evening bonus (default 120). */
  eveningFullMinutes?: number;
  /** Days that count as the weekend (default SA, SU). */
  weekendDays?: Weekday[];
  /** Points for each preference (defaults: length 40, evening 25, weekend 25, soon 0). */
  weights?: { length?: number; evening?: number; weekend?: number; soon?: number };
  /** `soon` points fall linearly to zero over this many days after `from` (default 14). */
  soonDays?: number;
  /** Reference date for `soon` (default: the first day given). */
  from?: LocalDate;
  /** Return at most this many windows (default: all). */
  limit?: number;
}

/** Structured explanation of a ranked window; the UI turns these into words. */
export type TogetherReason =
  | { code: 'length'; minutes: number; points: number }
  | { code: 'evening'; minutes: number; points: number }
  | { code: 'weekend'; weekday: Weekday; points: number }
  | { code: 'soon'; daysAhead: number; points: number }
  /** The window was already open at the search instant and has been shortened to start then. */
  | { code: 'in-progress'; originalStart: Instant; originalMinutes: number };

/** A free window with its local date, score and reasons. `startReason`/`endReason` are the engine's own. */
export interface RankedWindow extends FreeWindow {
  date: LocalDate;
  weekday: Weekday;
  /** Whole points: the sum of the reasons' points. Higher is better. */
  score: number;
  reasons: TogetherReason[];
}

export interface FindNextOptions {
  /** Ranking preferences (used for the minimums and to explain the result). `zone` defaults to the input zone. */
  preferences?: TogetherPreferences;
  /** Stop after this many local days from the day of `after` (default: the end of `input.range`). */
  maxDays?: number;
  /** Offer a window that is already open at `after`, shortened to start then (default true). */
  allowInProgress?: boolean;
}

export type NextTogetherResult =
  | {
      status: 'found';
      window: RankedWindow;
      /** Unknown days passed over before the window (empty when coverage is a simple cut-off). */
      skippedUnknown: LocalDate[];
    }
  | {
      /** No window on known days; the search reached days where someone's rota is unknown. Never treated as free. */
      status: 'unknown';
      unknownFrom: LocalDate;
      unknownFor: UserId[];
      searchedFrom: LocalDate;
      /** Exclusive. */
      searchedUntil: LocalDate;
    }
  | {
      /** Every day searched is known and none has a qualifying window. */
      status: 'none';
      searchedFrom: LocalDate;
      /** Exclusive. */
      searchedUntil: LocalDate;
    };

// ICS: exportCalendarIcs, importIcs.
export type IcsIssueCode =
  | 'not_icalendar'
  | 'too_large'
  | 'too_many_events'
  | 'malformed_line'
  | 'missing_uid'
  | 'duplicate_uid'
  | 'missing_start'
  | 'missing_title'
  | 'invalid_value'
  | 'unknown_timezone'
  | 'timezone_mapped'
  | 'zero_duration'
  | 'invalid_end'
  | 'unsupported_recurrence'
  | 'cancelled'
  | 'orphan_override'
  | 'dst_adjusted'
  | 'truncated'
  | 'ignored_value';

export interface IcsIssue {
  /** `error`: the event (or file) was not imported. `warning`: imported, but read the message. */
  severity: 'error' | 'warning';
  code: IcsIssueCode;
  /** 1-based line where the component or property starts (0 for the whole file). */
  line: number;
  uid?: string;
  message: string;
}

export interface IcsImportOptions {
  /** Destination calendar for every draft. */
  calendarId: CalendarId;
  /** Zone for floating times, all-day events and single UTC events (default DEFAULT_ZONE). */
  zone?: IanaZone;
  /**
   * 'preserve' (default): a UID that is a UUID (and X-SYNCLIFE-EVENT-ID on moved
   * occurrences) becomes the event id, so re-importing an export keeps identities.
   * 'derive': ids are always derived from calendarId + UID (+ the original date).
   * Derived ids are stable: the same file always proposes the same ids.
   */
  ids?: 'preserve' | 'derive';
  /** Title for events without SUMMARY. Without it such events are skipped (titles are never invented). */
  untitled?: string;
  /** Kind when X-SYNCLIFE-KIND is absent or unknown (default 'other'). */
  defaultKind?: EventKind;
  /** Stop after this many VEVENTs (default 10,000). */
  maxEvents?: number;
}

export interface IcsImportResult {
  drafts: EventDraft[];
  issues: IcsIssue[];
  /** X-WR-CALNAME, when present. */
  calendarName?: string;
}

export interface IcsExportOptions {
  /**
   * 'tzid' (default): local times with TZID and one VTIMEZONE per zone used.
   * 'utc': single timed events use UTC ("Z") times. Recurring timed events always
   * use TZID, because RRULE expansion in UTC would drift by an hour across DST.
   */
  timeFormat?: 'tzid' | 'utc';
  /** PRODID value (default "-//SYNC LIFE//Calendar Engine//EN"). */
  prodId?: string;
  /**
   * Add X-SYNCLIFE-KIND, X-SYNCLIFE-SHIFT-CODE, X-SYNCLIFE-BREAK-MINUTES,
   * X-SYNCLIFE-ZONE (when DTSTART carries no TZID: all-day or UTC) and, on moved
   * occurrences, X-SYNCLIFE-EVENT-ID (default true). Other clients ignore them;
   * importIcs uses them for a lossless round trip.
   */
  extensions?: boolean;
}

export interface IcsExportResult {
  /** The iCalendar stream: CRLF line endings, folded at 75 octets. */
  text: string;
  /** Number of VEVENT components written. */
  eventCount: number;
  /** Live events of this calendar that could not be written (malformed; use validateEvent). */
  skipped: { eventId: EventId; reason: 'invalid_zone' | 'invalid_time' | 'invalid_date' }[];
}

// Rota patterns: detectShiftPattern, projectPattern. Predictions are never events.
export interface PatternShift {
  title: string;
  kind: EventKind;
  shiftCode?: string;
  /** Wall-clock times in the pattern zone. */
  startTime: LocalTime;
  endTime: LocalTime;
  /** Local days after the start day on which the shift ends (1 for a night shift). */
  endDayOffset: number;
  breakMinutes?: number;
  location?: string;
}

export interface PatternDay {
  /** Day in the cycle: its dates are anchorDate + offset + k * periodDays. */
  offset: number;
  /** The usual shifts starting on this cycle day; empty = rest day. */
  shifts: PatternShift[];
  /** Days observed at this offset (leave excluded). 0 = never seen: nothing is predicted. */
  observed: number;
  /** Share of those days that match `shifts` (0..1). */
  agreement: number;
}

export interface ShiftPattern {
  calendarId: CalendarId;
  zone: IanaZone;
  periodDays: number;
  /** First observed day; cycle day 0. */
  anchorDate: LocalDate;
  days: PatternDay[];
  /** 0..1: chance-corrected agreement times an evidence factor for the number of cycles seen. */
  confidence: number;
  evidence: {
    observedFrom: LocalDate;
    /** Inclusive. */
    observedUntil: LocalDate;
    cycles: number;
    comparedDays: number;
    matchedDays: number;
    agreement: number;
    chanceAgreement: number;
    kappa: number;
    /** Days that differ from the usual shifts for their cycle day (swaps, overtime, sickness...). */
    mismatches: LocalDate[];
    /** Leave days, ignored when comparing. */
    leaveDays: LocalDate[];
  };
  /** Next best periods, for "did you mean" UI. */
  alternatives: { periodDays: number; confidence: number }[];
}

export type PatternDetection =
  | { status: 'found'; pattern: ShiftPattern }
  | {
      status: 'none';
      reason: 'no_shifts' | 'not_enough_data' | 'no_repeating_cycle';
      observedDays: number;
      /** Best confidence seen when the reason is `no_repeating_cycle`. */
      bestConfidence?: number;
      bestPeriodDays?: number;
    };

export interface DetectOptions {
  /** Shortest and longest cycle to consider (defaults 1 and 56 days). */
  minPeriodDays?: number;
  maxPeriodDays?: number;
  /** Whole cycles that must be observed (default 2, minimum 2). */
  minCycles?: number;
  /** Below this the result is `no_repeating_cycle` (default 0.5). */
  minConfidence?: number;
  /** Zone for wall-clock times and local days (default: the most common occurrence zone). */
  zone?: IanaZone;
  /** Only look at days in this range (start inclusive, end exclusive). */
  range?: DateRange;
}

export interface ProjectOptions {
  /** Existing occurrences: a date with a shift, work, rest or leave entry on the pattern's calendar gets no prediction. */
  existing?: Occurrence[];
  /** Nothing is proposed from a pattern below this confidence (default 0.5). */
  minConfidence?: number;
  /** Cycle days observed less consistently than this are skipped (default 0.5). */
  minDayAgreement?: number;
  /** Longest range accepted (default 366 days). */
  maxDays?: number;
}

/** A proposed shift. Never saved automatically: the user reviews and confirms each draft. */
export interface PredictedShift {
  prediction: true;
  date: LocalDate;
  cycleDay: number;
  /** pattern.confidence x the cycle day's agreement. */
  confidence: number;
  draft: EventDraft;
  /** True when a wall-clock time fell in a DST gap and was moved forward. */
  adjusted: boolean;
}

export interface Projection {
  status: 'ok' | 'low_confidence';
  predictions: PredictedShift[];
  skipped: { date: LocalDate; reason: 'existing' | 'low_agreement' | 'unobserved' }[];
}

// Absences: explainAbsences.
/** What one explicit absence did in calculateAvailability (engine-004; v0.3 adds `allDay`). */
export interface AbsenceEffect {
  eventId: EventId;
  calendarId: CalendarId;
  /** Owner of the work calendar: the person who is absent. */
  userId: UserId;
  kind: EventKind;
  /**
   * false: a timed `rest`/`leave`. true (v0.3, ISS-060): an all-day `leave` with
   * `leaveCoversWork: true`; its dates are the event's own local dates.
   */
  allDay: boolean;
  start: Instant;
  end: Instant;
  /**
   * `applied`: wholly inside the owner's confirmed coverage. `partly-applied`: the
   * part after the coverage cut-off is an ordinary busy event. `not-applied`: the
   * owner's rota is unknown for all of it, so all of it is busy.
   */
  status: 'applied' | 'partly-applied' | 'not-applied';
  /**
   * The part treated as an absence (inside confirmed coverage), or null. For an all-day leave,
   * from its first date to the end of its last confirmed date, in the event's zone.
   */
  trusted: { start: Instant; end: Instant } | null;
  /**
   * Work time this absence removes, per `shift`/`work` occurrence on the same
   * calendar, before buffers (travel and rest of the remaining work may still
   * cover some of it). Overlapping absences each report the overlap. An all-day
   * leave removes whole occurrences recorded on its confirmed dates (the whole
   * occurrence is listed, even the part of a night shift after midnight).
   */
  freed: { workEventId: EventId; start: Instant; end: Instant; minutes: number }[];
  freedMinutes: number;
}

export interface CalendarEngineV3 extends CalendarEngineV2 {
  /** The next Together Time window after `after`, in time order. Unknown days are never free. */
  findNextTogetherWindow(input: AvailabilityInput, after: Instant, options?: FindNextOptions): NextTogetherResult;
  /** Ranks the windows of calculateAvailability output, best first; unknown days contribute nothing. */
  rankTogetherWindows(days: DayAvailability[], preferences?: TogetherPreferences): RankedWindow[];
  /** One VCALENDAR for one calendar; deterministic (no clock). */
  exportCalendarIcs(calendar: Calendar, events: CalendarEvent[], options?: IcsExportOptions): IcsExportResult;
  /** Tolerant parser; returns drafts to preview, never saves. */
  importIcs(text: string, options: IcsImportOptions): IcsImportResult;
  /** Finds a repeating cycle in one partner's shifts. */
  detectShiftPattern(occurrences: Occurrence[], calendarId: CalendarId, options?: DetectOptions): PatternDetection;
  /** Proposes shifts from a pattern; never creates anything. */
  projectPattern(pattern: ShiftPattern, range: DateRange, options?: ProjectOptions): Projection;
  /** Every explicit absence in `input.occurrences` and what it frees (validates `range`, does not use it). */
  explainAbsences(input: AvailabilityInput): AbsenceEffect[];
}
