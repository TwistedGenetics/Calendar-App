// Phase 1 prototype types. These are UI-facing shapes for synthetic data only.
// The authoritative event schema (UUIDs, UTC + IANA zone, recurrence, revisions,
// tombstones) is Phase 2 scope - see docs/SPECIFICATION.md.

export type UserId = 'jamie' | 'sam';
export type CalendarId = 'jamie-work' | 'sam-work' | 'family';

export interface Member {
  id: UserId;
  name: string;
  initials: string;
}

export interface CalendarDef {
  id: CalendarId;
  name: string;
  kind: 'work' | 'family';
  /** Work calendars have exactly one owner; the family calendar is jointly owned (null). */
  ownerId: UserId | null;
  colour: string;
  defaultColour: string;
  visible: boolean;
}

export type EventType =
  | 'shift'
  | 'work'
  | 'meeting'
  | 'appointment'
  | 'social'
  | 'household'
  | 'holiday'
  | 'birthday'
  | 'leave';

export interface CalEvent {
  id: string;
  calendarId: CalendarId;
  title: string;
  type: EventType;
  /** Local wall-clock start (prototype treats all times as Europe/London local). */
  start: Date;
  /** Exclusive end. For all-day events this is local midnight after the last day. */
  end: Date;
  allDay?: boolean;
  location?: string;
  notes?: string;
  breakMinutes?: number;
  shiftCode?: string;
  authorId: UserId;
  /** Set when the event was created by a rota import batch (enables batch undo). */
  importBatchId?: string;
}

export type ViewMode = 'month' | 'week' | 'day' | 'agenda';
export type Route = 'calendar' | 'together' | 'rota' | 'calendars' | 'settings';
export type ThemePref = 'system' | 'light' | 'dark';
export type TextSize = 'standard' | 'large' | 'xlarge';

export interface TogetherSettings {
  /** Minutes after midnight. */
  wakeStart: number;
  wakeEnd: number;
  commuteMinutes: number;
  restAfterNightMinutes: number;
  minWindowMinutes: number;
}
