// validateEvent: semantic validation of an event or draft against its calendars.
// Complements the contract's zod schemas (shape, unknown fields) with checks that
// need calendar context or date maths. Presentation-level authorisation only: the
// server and database policies remain the security boundary.
import type { Calendar, CalendarEvent, EventDraft, EventKind, UserId, ValidationIssue, ValidationResult } from '@synclife/contracts';
import { MS_DAY, WEEKDAY_CODES, dayOfWall, parseInstant, parseLocalDate, weekdayOf } from './civil';
import { ALL_KINDS } from './kinds';
import { isKnownZone, toWall } from './tz';

/** Field limits; they mirror packages/contracts/src/schemas.ts (v0.2). */
export const LIMITS = {
  title: 200,
  location: 300,
  notes: 5000,
  shiftCode: 12,
  breakMinutes: 24 * 60,
  interval: 366,
  count: 5000,
} as const;

const FREQS = new Set(['daily', 'weekly', 'monthly', 'yearly']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Returns every problem found (not just the first), each with a dotted path
 * matching the contract's zod paths (for example "recurrence.exceptions.2").
 * `not_owner` is reported when `actingUserId` writes to a work calendar it does
 * not own, or to a family calendar of a household whose work calendars (in
 * `calendars`) show it is not a member.
 */
export function validateEvent(event: CalendarEvent | EventDraft, ctx: { calendars: Calendar[]; actingUserId?: UserId }): ValidationResult {
  const issues: ValidationIssue[] = [];
  const add = (path: string, code: ValidationIssue['code'], message: string) => issues.push({ path, code, message });

  if (typeof event !== 'object' || event === null) {
    add('', 'invalid_value', 'Event must be an object');
    return { ok: false, issues };
  }
  const e = event as Partial<CalendarEvent> & Record<string, unknown>;

  if (typeof e.id !== 'string' || !UUID.test(e.id)) add('id', 'invalid_value', 'Event id must be a UUID');

  // Calendar, household and ownership.
  const calendars = Array.isArray(ctx?.calendars) ? ctx.calendars : [];
  const calendar = calendars.find((c) => c.id === e.calendarId);
  if (!calendar) add('calendarId', 'unknown_calendar', 'Calendar not found');
  else {
    if (typeof e.householdId === 'string' && e.householdId !== calendar.householdId) {
      add('calendarId', 'unknown_calendar', 'Calendar belongs to a different household');
    }
    const actor = ctx.actingUserId;
    if (actor !== undefined) {
      if (calendar.kind === 'work' && calendar.ownerId !== actor) {
        add('calendarId', 'not_owner', 'Only the owner can change events on a work calendar');
      } else if (calendar.kind === 'family') {
        const members = calendars.filter((c) => c.kind === 'work' && c.householdId === calendar.householdId).map((c) => c.ownerId);
        if (members.length > 0 && !members.includes(actor)) add('calendarId', 'not_owner', 'Only household members can change family events');
      }
    }
  }

  // Text fields.
  if (typeof e.title !== 'string' || e.title.trim().length === 0) add('title', 'invalid_value', 'Title is required');
  else if (e.title.trim().length > LIMITS.title) add('title', 'too_long', `Title must be at most ${LIMITS.title} characters`);
  if (e.location !== undefined) {
    if (typeof e.location !== 'string') add('location', 'invalid_value', 'Location must be text');
    else if (e.location.length > LIMITS.location) add('location', 'too_long', `Location must be at most ${LIMITS.location} characters`);
  }
  if (e.notes !== undefined) {
    if (typeof e.notes !== 'string') add('notes', 'invalid_value', 'Notes must be text');
    else if (e.notes.length > LIMITS.notes) add('notes', 'too_long', `Notes must be at most ${LIMITS.notes} characters`);
  }
  if (e.shiftCode !== undefined) {
    if (typeof e.shiftCode !== 'string' || e.shiftCode.length === 0) add('shiftCode', 'invalid_value', 'Shift code must be non-empty text');
    else if (e.shiftCode.length > LIMITS.shiftCode) add('shiftCode', 'too_long', `Shift code must be at most ${LIMITS.shiftCode} characters`);
  }
  if (typeof e.kind !== 'string' || !ALL_KINDS.has(e.kind as EventKind)) add('kind', 'invalid_value', 'Unknown event kind');
  // v0.3 (ISS-060): a boolean when present. It only has an effect on an all-day `leave` on a
  // work calendar; elsewhere it is ignored rather than reported, so changing an event's kind
  // or timing never makes it invalid.
  if (e.leaveCoversWork !== undefined && typeof e.leaveCoversWork !== 'boolean') add('leaveCoversWork', 'invalid_value', 'leaveCoversWork must be true or false');
  const breakOk = e.breakMinutes === undefined || (Number.isInteger(e.breakMinutes) && e.breakMinutes >= 0 && e.breakMinutes <= LIMITS.breakMinutes);
  if (!breakOk) add('breakMinutes', 'invalid_value', `Break must be a whole number of minutes from 0 to ${LIMITS.breakMinutes}`);

  // Zone and timing.
  const zoneOk = isKnownZone(e.zone);
  if (!zoneOk) add('zone', 'invalid_zone', 'Unknown IANA time zone');
  let startDay: number | null = null;
  /** Nominal (wall-clock) length, used for recurrence overlap checks. */
  let wallLength: number | null = null;
  if (e.timing === 'timed') {
    const start = parseInstant(e.start);
    const end = parseInstant(e.end);
    if (start === null) add('start', 'invalid_time', 'Start must be an ISO 8601 UTC instant');
    if (end === null) add('end', 'invalid_time', 'End must be an ISO 8601 UTC instant');
    if (start !== null && end !== null) {
      if (end <= start) add('end', 'end_before_start', 'End must follow start');
      else if (breakOk && e.breakMinutes !== undefined && e.breakMinutes * 60_000 >= end - start) {
        add('breakMinutes', 'invalid_value', 'Break must be shorter than the event');
      }
      if (zoneOk) {
        startDay = dayOfWall(toWall(e.zone as string, start));
        wallLength = toWall(e.zone as string, end) - toWall(e.zone as string, start);
      }
    }
  } else if (e.timing === 'all-day') {
    const sd = parseLocalDate(e.startDate);
    const ed = parseLocalDate(e.endDate);
    if (sd === null) add('startDate', 'invalid_date', 'Start date must be a valid YYYY-MM-DD date');
    if (ed === null) add('endDate', 'invalid_date', 'End date must be a valid YYYY-MM-DD date');
    if (sd !== null && ed !== null) {
      if (ed <= sd) add('endDate', 'end_before_start', 'End date is exclusive and must be after the start date');
      startDay = sd;
      wallLength = (ed - sd) * MS_DAY;
    }
  } else {
    add('timing', 'invalid_value', "Timing must be 'timed' or 'all-day'");
  }

  if (e.recurrence !== undefined) checkRecurrence(e, startDay, wallLength, add);
  if (e.recurrenceOf !== undefined) {
    const link = e.recurrenceOf as unknown as Record<string, unknown> | null;
    if (typeof link !== 'object' || link === null) add('recurrenceOf', 'invalid_value', 'recurrenceOf must be an object');
    else {
      if (typeof link.seriesId !== 'string' || !UUID.test(link.seriesId)) add('recurrenceOf.seriesId', 'invalid_value', 'Series id must be a UUID');
      else if (link.seriesId === e.id) add('recurrenceOf.seriesId', 'invalid_value', 'An event cannot be an occurrence of itself');
      if (parseLocalDate(link.originalStartDate) === null) add('recurrenceOf.originalStartDate', 'invalid_date', 'Original start date must be a valid YYYY-MM-DD date');
    }
  }

  return { ok: issues.length === 0, issues };
}

function checkRecurrence(
  e: Partial<CalendarEvent>,
  startDay: number | null,
  wallLength: number | null,
  add: (path: string, code: ValidationIssue['code'], message: string) => void,
): void {
  const r = e.recurrence as unknown as Record<string, unknown> | null;
  const P = 'recurrence';
  if (typeof r !== 'object' || r === null) {
    add(P, 'invalid_recurrence', 'Recurrence must be an object');
    return;
  }
  if (e.recurrenceOf !== undefined) add(P, 'invalid_recurrence', 'A moved occurrence cannot itself repeat');
  const freqOk = typeof r.freq === 'string' && FREQS.has(r.freq);
  if (!freqOk) add(`${P}.freq`, 'invalid_recurrence', 'Frequency must be daily, weekly, monthly or yearly');
  const interval = r.interval;
  const intervalOk = Number.isInteger(interval) && (interval as number) >= 1 && (interval as number) <= LIMITS.interval;
  if (!intervalOk) add(`${P}.interval`, 'invalid_recurrence', `Interval must be a whole number from 1 to ${LIMITS.interval}`);
  if (r.count !== undefined && !(Number.isInteger(r.count) && (r.count as number) >= 1 && (r.count as number) <= LIMITS.count)) {
    add(`${P}.count`, 'invalid_recurrence', `Count must be a whole number from 1 to ${LIMITS.count}`);
  }
  if (r.count !== undefined && r.until !== undefined) add(`${P}.count`, 'invalid_recurrence', 'Use count or until, not both');
  if (r.until !== undefined) {
    const until = parseLocalDate(r.until);
    if (until === null) add(`${P}.until`, 'invalid_date', 'Until must be a valid YYYY-MM-DD date');
    else if (startDay !== null && until < startDay) add(`${P}.until`, 'invalid_recurrence', 'Until must not be before the first occurrence');
  }
  let weekdays: number[] | null = null;
  if (r.byWeekday !== undefined) {
    if (!Array.isArray(r.byWeekday) || r.byWeekday.length === 0) add(`${P}.byWeekday`, 'invalid_recurrence', 'Choose at least one weekday');
    else {
      const idx: number[] = [];
      r.byWeekday.forEach((w: unknown, i: number) => {
        const k = (WEEKDAY_CODES as readonly unknown[]).indexOf(w);
        if (k < 0) add(`${P}.byWeekday.${i}`, 'invalid_recurrence', 'Weekday must be one of MO, TU, WE, TH, FR, SA, SU');
        else idx.push(k);
      });
      weekdays = [...new Set(idx)].sort((a, b) => a - b);
    }
  }
  if (r.exceptions !== undefined) {
    if (!Array.isArray(r.exceptions)) add(`${P}.exceptions`, 'invalid_recurrence', 'Exceptions must be a list of dates');
    else {
      r.exceptions.forEach((x: unknown, i: number) => {
        if (parseLocalDate(x) === null) add(`${P}.exceptions.${i}`, 'invalid_date', 'Exception must be a valid YYYY-MM-DD date');
      });
    }
  }
  // Sanity: an occurrence must end before the next one starts.
  if (freqOk && intervalOk && wallLength !== null && startDay !== null) {
    const gap = minGapDays(r.freq as string, interval as number, weekdays, startDay);
    if (wallLength > gap * MS_DAY) add(P, 'invalid_recurrence', 'Each occurrence would overlap the next one; shorten the event or repeat less often');
  }
}

/** Lower bound on the number of days between consecutive instance starts. */
function minGapDays(freq: string, interval: number, weekdays: number[] | null, startDay: number): number {
  const cyclic = (wds: number[], span: number) => {
    if (wds.length <= 1) return span;
    let m = span - (wds[wds.length - 1]! - wds[0]!);
    for (let i = 1; i < wds.length; i++) m = Math.min(m, wds[i]! - wds[i - 1]!);
    return m;
  };
  switch (freq) {
    case 'daily':
      return interval;
    case 'weekly':
      return cyclic(weekdays ?? [weekdayOf(startDay)], 7 * interval);
    case 'monthly':
      return weekdays ? cyclic(weekdays, 7) : 28 * interval;
    default:
      return weekdays ? cyclic(weekdays, 7) : 365 * interval;
  }
}
