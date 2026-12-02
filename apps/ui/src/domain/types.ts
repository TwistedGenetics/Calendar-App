// UI view models. Components render these shapes; they are produced from the
// shared contract (CalendarEvent / Calendar, @synclife/contracts v0.1) by the
// mapping layer in src/model/. Writes never use these shapes directly: they go
// through the RepositoryAdapter with contract drafts and patches.
//
// Calendar and member keys below are UI SLOT keys (presentation only: CSS colour
// variables, lane order, owner initials). The contract UUIDs travel alongside
// (`contractId`, `eventId`) and are what the adapter sees.
import type { EventKind } from '@synclife/contracts';

/** Household member slot: first member -> 'jamie', second -> 'sam' (the synthetic household). */
export type UserId = 'jamie' | 'sam';
/** Calendar slot: each member's work calendar plus the shared family calendar. */
export type CalendarId = 'jamie-work' | 'sam-work' | 'family';

export interface Member {
  id: UserId;
  name: string;
  initials: string;
}

export interface CalendarDef {
  id: CalendarId;
  /** Contract calendar UUID. */
  contractId: string;
  /** Contract revision (optimistic concurrency for renames). */
  revision: number;
  name: string;
  kind: 'work' | 'family';
  /** Work calendars have exactly one owner; the family calendar is jointly owned (null). */
  ownerId: UserId | null;
  /** Per-device viewer colour (ISS-006); defaults to the calendar's shared colour. */
  colour: string;
  defaultColour: string;
  visible: boolean;
}

export type EventType = EventKind;

export interface CalEvent {
  /** View id: the contract event id, or `${eventId}::${date}` for an occurrence of a recurring series. */
  id: string;
  /** Contract event id (UUID) used for every write. */
  eventId: string;
  /** Contract revision this view was built from (sent as expectedRevision). */
  revision: number;
  calendarId: CalendarId;
  title: string;
  type: EventType;
  /** Instant; rendered in the device zone (Europe/London for the household). */
  start: Date;
  /** Exclusive end. For all-day events this is local midnight after the last day. */
  end: Date;
  allDay?: boolean;
  location?: string;
  notes?: string;
  breakMinutes?: number;
  shiftCode?: string;
  /** Member who created the event (null if not a current member). */
  authorId: UserId | null;
  /** Set when the event came from a rota import batch. */
  importBatchId?: string;
  /** Occurrence of a recurring series (series editing is not offered in the prototype). */
  recurring?: boolean;
}

export type ViewMode = 'month' | 'week' | 'day' | 'agenda';
export type Route = 'calendar' | 'together' | 'rota' | 'availability' | 'calendars' | 'settings';
export type { ThemePref } from '../theme/preference';
export type TextSize = 'standard' | 'large' | 'xlarge';

export interface TogetherSettings {
  /** Minutes after midnight. */
  wakeStart: number;
  wakeEnd: number;
  commuteMinutes: number;
  restAfterNightMinutes: number;
  minWindowMinutes: number;
}
