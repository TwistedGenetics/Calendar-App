// Pure event state transitions shared by the authoritative backend and the
// client's optimistic view, so both compute the same shape. Server-managed
// fields (householdId, revision, author, timestamps, tombstone) are set here and
// never taken from a client payload.
import { parseCalendarEvent } from '@synclife/contracts';
import type { CalendarEvent, EventDraft, HouseholdId, Instant, Result, TimeWindow, UserId } from '@synclife/contracts';
import type { WirePatch } from './validation';

export interface WriteContext {
  householdId: HouseholdId;
  userId: UserId;
  /** Server clock on the backend; client clock only for optimistic placeholders. */
  now: Instant;
}

const TIMING_KEYS = ['start', 'end', 'startDate', 'endDate'] as const;

export function materializeCreate(draft: EventDraft, ctx: WriteContext): Result<CalendarEvent> {
  return parseCalendarEvent({
    ...draft,
    householdId: ctx.householdId,
    revision: 1,
    createdBy: ctx.userId,
    updatedBy: ctx.userId,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  });
}

/**
 * Merge a (shape-checked) wire patch into an event and re-validate the result.
 * Changing `timing` drops the previous timing fields, so the patch must supply the
 * new ones in full. Updating a tombstone restores it (callers enforce the revision
 * check first, so this only happens when the client has seen the deletion).
 */
export function materializeUpdate(current: CalendarEvent, patch: WirePatch, ctx: Omit<WriteContext, 'householdId'>): Result<CalendarEvent> {
  const next: Record<string, unknown> = { ...current };
  delete next.deletedAt;
  if ('timing' in patch && patch.timing !== current.timing) {
    for (const k of TIMING_KEYS) delete next[k];
  }
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === undefined) delete next[k];
    else next[k] = v;
  }
  next.revision = current.revision + 1;
  next.updatedBy = ctx.userId;
  next.updatedAt = ctx.now;
  return parseCalendarEvent(next);
}

export function materializeDelete(current: CalendarEvent, ctx: Omit<WriteContext, 'householdId'>): CalendarEvent {
  return { ...current, revision: current.revision + 1, updatedBy: ctx.userId, updatedAt: ctx.now, deletedAt: ctx.now };
}

/** Cached tombstones keep only what sync needs: deleted content (notes, location) is dropped. */
export function redactTombstone(event: CalendarEvent): CalendarEvent {
  if (!event.deletedAt) return event;
  const copy: Record<string, unknown> = { ...event };
  delete copy.notes;
  delete copy.location;
  return copy as unknown as CalendarEvent;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Largest UTC offset magnitude in the tz database is 14 h. */
const MAX_OFFSET = 14 * HOUR;

/**
 * Conservative window filter (a superset): all-day events are widened by the
 * maximum zone offset and recurring series are kept until their `until` date or an
 * upper bound for `count` (indefinitely if neither). Exact expansion is the calendar engine's job.
 */
export function overlapsWindow(event: CalendarEvent, window: TimeWindow): boolean {
  const wStart = Date.parse(window.start);
  const wEnd = Date.parse(window.end);
  let start: number;
  let end: number;
  if (event.timing === 'timed') {
    start = Date.parse(event.start);
    end = Date.parse(event.end);
  } else {
    start = Date.parse(`${event.startDate}T00:00:00Z`) - MAX_OFFSET;
    end = Date.parse(`${event.endDate}T00:00:00Z`) + MAX_OFFSET;
  }
  const r = event.recurrence;
  if (r) {
    const duration = end - start;
    if (r.until) {
      end = Date.parse(`${r.until}T00:00:00Z`) + DAY + MAX_OFFSET + duration;
    } else if (r.count !== undefined) {
      // Upper bound on the span of `count` occurrences: each step is at most one period
      // (a weekday filter on a daily rule can stretch a step to a week).
      const periodDays = r.freq === 'daily' ? (r.byWeekday ? 7 : 1) : r.freq === 'weekly' ? 7 : r.freq === 'monthly' ? 31 : 366;
      end = start + r.count * r.interval * periodDays * DAY + 2 * HOUR + duration;
    } else {
      end = Number.POSITIVE_INFINITY;
    }
  }
  return start < wEnd && end > wStart;
}

export function eventSortKey(event: CalendarEvent): string {
  return event.timing === 'timed' ? event.start : `${event.startDate}T00:00:00Z`;
}
