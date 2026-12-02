// ICS export per calendar (RFC 5545). Pure: the same calendar and events always
// give byte-identical output (DTSTAMP comes from the event's updatedAt, never the clock).
import type { Calendar, CalendarEvent, EventId, Recurrence } from '@synclife/contracts';
import { MS_DAY, parseInstant, parseLocalDate, timeOfWall, wallAtDay } from '../civil';
import { ABSENCE_KINDS } from '../kinds';
import { isKnownZone, resolveWall, toWall, wallToInstantCompatible } from '../tz';
import { escapeText, paramValue, serialise } from './text';
import { formatUtc, formatWall, vtimezoneLines } from './vtimezone';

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

export const DEFAULT_PROD_ID = '-//SYNC LIFE//Calendar Engine//EN';

const isDeleted = (e: CalendarEvent): boolean => e.deletedAt !== undefined && e.deletedAt !== null && e.deletedAt !== '';

const dateValue = (day: number): string => formatWall(wallAtDay(day)).slice(0, 8);

interface ZoneUse {
  minYear: number;
  maxYear: number;
}

/**
 * Writes one VCALENDAR for `calendar` with every live event of that calendar.
 * - Tombstones are excluded, and so are moved occurrences of a deleted series.
 * - UID is the event ID (a UUID, as RFC 7986 recommends). A moved occurrence whose
 *   series is exported is written as an override: the series UID plus
 *   RECURRENCE-ID (its original start), and its date is left out of EXDATE.
 * - Timed events use TZID local times (UTC for a single event whose stored instant
 *   is the later of two ambiguous wall times, or whose wall-clock end is not after
 *   its start); all-day events use VALUE=DATE with an exclusive DTEND.
 * - RRULE covers the contract subset: FREQ, INTERVAL, BYDAY, COUNT or UNTIL
 *   (UTC end of the local `until` day for timed series, a DATE for all-day series)
 *   and WKST=MO for weekly rules with an interval; EXDATE lists cancelled dates.
 * - All-day events and rest/leave on work calendars are TRANSP:TRANSPARENT.
 * - DTSTAMP and LAST-MODIFIED are `updatedAt`, CREATED is `createdAt`, SEQUENCE is revision - 1.
 */
export function exportCalendarIcs(calendar: Calendar, events: CalendarEvent[], options?: IcsExportOptions): IcsExportResult {
  const utc = options?.timeFormat === 'utc';
  const ext = options?.extensions !== false;
  const mine = (events ?? []).filter((e) => e && e.calendarId === calendar.id);
  const deleted = new Set((events ?? []).filter((e) => e && isDeleted(e)).map((e) => e.id));
  const live = mine.filter((e) => !isDeleted(e));
  const masters = new Map<string, CalendarEvent>();
  for (const e of live) if (!e.recurrenceOf && e.recurrence && !masters.has(e.id)) masters.set(e.id, e);

  const skipped: IcsExportResult['skipped'] = [];
  const zones = new Map<string, ZoneUse>();
  const useZone = (zone: string, fromMs: number, toMs: number) => {
    const a = new Date(fromMs).getUTCFullYear();
    const b = new Date(toMs).getUTCFullYear();
    const z = zones.get(zone);
    if (!z) zones.set(zone, { minYear: a, maxYear: b });
    else zones.set(zone, { minYear: Math.min(z.minYear, a), maxYear: Math.max(z.maxYear, b) });
  };

  interface Entry {
    sortStart: number;
    uid: string;
    rid: string;
    lines: string[];
  }
  const entries: Entry[] = [];
  const overridesBySeries = new Map<string, Set<number>>();
  // Overrides first, so their dates can be removed from the series' EXDATE.
  const overrides: CalendarEvent[] = [];
  const singles: CalendarEvent[] = [];
  for (const e of live) {
    if (e.recurrenceOf) {
      if (deleted.has(e.recurrenceOf.seriesId)) continue;
      const day = parseLocalDate(e.recurrenceOf.originalStartDate);
      if (masters.has(e.recurrenceOf.seriesId) && day !== null) {
        overrides.push(e);
        let set = overridesBySeries.get(e.recurrenceOf.seriesId);
        if (!set) overridesBySeries.set(e.recurrenceOf.seriesId, (set = new Set()));
        set.add(day);
        continue;
      }
    }
    singles.push(e);
  }

  const timing = (e: CalendarEvent, recurring: boolean): { lines: string[]; start: number; startTod: number } | null => {
    if (!isKnownZone(e.zone)) {
      skipped.push({ eventId: e.id, reason: 'invalid_zone' });
      return null;
    }
    if (e.timing === 'all-day') {
      const sd = parseLocalDate(e.startDate);
      const ed = parseLocalDate(e.endDate);
      if (sd === null || ed === null || ed <= sd) {
        skipped.push({ eventId: e.id, reason: 'invalid_date' });
        return null;
      }
      const lines = [`DTSTART;VALUE=DATE:${dateValue(sd)}`, `DTEND;VALUE=DATE:${dateValue(ed)}`];
      if (ext) lines.push(`X-SYNCLIFE-ZONE:${e.zone}`);
      return { lines, start: wallToInstantCompatible(e.zone, wallAtDay(sd)), startTod: 0 };
    }
    const s = parseInstant(e.start);
    const en = parseInstant(e.end);
    if (s === null || en === null || en <= s) {
      skipped.push({ eventId: e.id, reason: 'invalid_time' });
      return null;
    }
    const sw = toWall(e.zone, s);
    const ew = toWall(e.zone, en);
    const exact = (wall: number, t: number) => {
      const r = resolveWall(e.zone, wall);
      return r.kind === 'unique' ? r.instant === t : r.kind === 'ambiguous' ? r.earlier === t : false;
    };
    const local = !utc || recurring;
    const startLocal = local && (recurring || exact(sw, s));
    const endLocal = startLocal && ew > sw && exact(ew, en);
    if (startLocal || endLocal) useZone(e.zone, s, en);
    const tz = `TZID=${paramValue(e.zone)}`;
    const lines = [startLocal ? `DTSTART;${tz}:${formatWall(sw)}` : `DTSTART:${formatUtc(s)}`, endLocal ? `DTEND;${tz}:${formatWall(ew)}` : `DTEND:${formatUtc(en)}`];
    // Without a TZID on DTSTART the planning zone would be lost; keep it for our own importer.
    if (!startLocal && ext) lines.push(`X-SYNCLIFE-ZONE:${e.zone}`);
    return { lines, start: s, startTod: timeOfWall(sw) };
  };

  const common = (e: CalendarEvent): string[] => {
    const out = [`SUMMARY:${escapeText(e.title ?? '')}`];
    if (typeof e.location === 'string' && e.location.length > 0) out.push(`LOCATION:${escapeText(e.location)}`);
    if (typeof e.notes === 'string' && e.notes.length > 0) out.push(`DESCRIPTION:${escapeText(e.notes)}`);
    const transparent = e.timing === 'all-day' || (calendar.kind === 'work' && ABSENCE_KINDS.has(e.kind));
    if (transparent) out.push('TRANSP:TRANSPARENT');
    if (ext) {
      out.push(`X-SYNCLIFE-KIND:${e.kind}`);
      if (typeof e.shiftCode === 'string' && e.shiftCode.length > 0) out.push(`X-SYNCLIFE-SHIFT-CODE:${escapeText(e.shiftCode)}`);
      if (Number.isInteger(e.breakMinutes)) out.push(`X-SYNCLIFE-BREAK-MINUTES:${e.breakMinutes}`);
    }
    return out;
  };

  const stamps = (e: CalendarEvent): string[] => {
    const out: string[] = [];
    const updated = parseInstant(e.updatedAt);
    const created = parseInstant(e.createdAt);
    out.push(`DTSTAMP:${formatUtc(updated ?? created ?? 0)}`);
    if (created !== null) out.push(`CREATED:${formatUtc(created)}`);
    if (updated !== null) out.push(`LAST-MODIFIED:${formatUtc(updated)}`);
    if (Number.isInteger(e.revision) && e.revision >= 1) out.push(`SEQUENCE:${e.revision - 1}`);
    return out;
  };

  const seriesTod = new Map<string, number>();
  for (const e of singles) {
    const recurring = !e.recurrenceOf && e.recurrence !== undefined && e.recurrence !== null;
    const t = timing(e, recurring);
    if (!t) continue;
    const lines = ['BEGIN:VEVENT', `UID:${e.id}`, ...stamps(e), ...t.lines];
    if (recurring) {
      seriesTod.set(e.id, t.startTod);
      lines.push(...recurrenceLines(e, e.recurrence!, t.startTod, overridesBySeries.get(e.id) ?? new Set(), useZone));
    }
    lines.push(...common(e), 'END:VEVENT');
    entries.push({ sortStart: t.start, uid: e.id, rid: '', lines });
  }
  for (const e of overrides) {
    const series = masters.get(e.recurrenceOf!.seriesId)!;
    const tod = seriesTod.get(series.id);
    if (tod === undefined) {
      // The series itself could not be written; keep the occurrence as its own event.
      const t = timing(e, false);
      if (!t) continue;
      entries.push({ sortStart: t.start, uid: e.id, rid: '', lines: ['BEGIN:VEVENT', `UID:${e.id}`, ...stamps(e), ...t.lines, ...common(e), 'END:VEVENT'] });
      continue;
    }
    const t = timing(e, false);
    if (!t) continue;
    const day = parseLocalDate(e.recurrenceOf!.originalStartDate)!;
    const rid =
      series.timing === 'all-day' ? `RECURRENCE-ID;VALUE=DATE:${dateValue(day)}` : `RECURRENCE-ID;TZID=${paramValue(series.zone)}:${formatWall(wallAtDay(day) + tod)}`;
    const lines = ['BEGIN:VEVENT', `UID:${series.id}`, ...stamps(e), rid, ...t.lines];
    if (ext) lines.push(`X-SYNCLIFE-EVENT-ID:${e.id}`);
    lines.push(...common(e), 'END:VEVENT');
    const seriesEntry = entries.find((x) => x.uid === series.id && x.rid === '');
    entries.push({ sortStart: seriesEntry?.sortStart ?? t.start, uid: series.id, rid: e.recurrenceOf!.originalStartDate, lines });
  }
  entries.sort((a, b) => a.sortStart - b.sortStart || (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0) || (a.rid < b.rid ? -1 : a.rid > b.rid ? 1 : 0));

  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:${escapeText(options?.prodId ?? DEFAULT_PROD_ID)}`, 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${escapeText(calendar.name ?? '')}`];
  for (const zone of [...zones.keys()].sort()) {
    const z = zones.get(zone)!;
    const from = z.minYear - 1;
    const to = Math.min(Math.max(z.maxYear + 1, z.minYear + 4), z.minYear + 60);
    lines.push(...vtimezoneLines(zone, from, to));
  }
  for (const e of entries) lines.push(...e.lines);
  lines.push('END:VCALENDAR');
  return { text: serialise(lines), eventCount: entries.length, skipped };
}

function recurrenceLines(
  e: CalendarEvent,
  r: Recurrence,
  startTod: number,
  overridden: Set<number>,
  useZone: (zone: string, fromMs: number, toMs: number) => void,
): string[] {
  const parts = [`FREQ=${String(r.freq).toUpperCase()}`];
  if (Number.isInteger(r.interval) && r.interval > 1) parts.push(`INTERVAL=${r.interval}`);
  if (Array.isArray(r.byWeekday) && r.byWeekday.length > 0) parts.push(`BYDAY=${r.byWeekday.join(',')}`);
  const first = e.timing === 'timed' ? parseInstant(e.start) : null;
  if (Number.isInteger(r.count)) {
    parts.push(`COUNT=${r.count}`);
    // Make sure the VTIMEZONE covers the whole series (roughly; capped later at 60 years).
    const period = { daily: 1, weekly: 7, monthly: 31, yearly: 366 }[r.freq] ?? 366;
    if (first !== null) useZone(e.zone, first, first + Math.min((r.count as number) * Math.max(r.interval, 1) * period, 60 * 366) * MS_DAY);
  } else if (r.until !== undefined) {
    const until = parseLocalDate(r.until);
    if (until !== null) {
      if (e.timing === 'all-day') parts.push(`UNTIL=${dateValue(until)}`);
      else {
        // Last second of the local `until` day, in UTC (RFC 5545: UNTIL is UTC when DTSTART has a TZID).
        const endOfDay = wallToInstantCompatible(e.zone, wallAtDay(until + 1)) - 1000;
        parts.push(`UNTIL=${formatUtc(endOfDay)}`);
        useZone(e.zone, endOfDay, endOfDay);
      }
    }
  } else if (first !== null) {
    // Unbounded: make sure the VTIMEZONE covers a few years ahead.
    useZone(e.zone, first, first + 4 * 366 * MS_DAY);
  }
  if (r.freq === 'weekly' && Number.isInteger(r.interval) && r.interval > 1) parts.push('WKST=MO');
  const lines = [`RRULE:${parts.join(';')}`];
  const days = new Set<number>();
  for (const x of Array.isArray(r.exceptions) ? r.exceptions : []) {
    const d = parseLocalDate(x);
    if (d !== null && !overridden.has(d)) days.add(d);
  }
  if (days.size > 0) {
    const sorted = [...days].sort((a, b) => a - b);
    if (e.timing === 'all-day') lines.push(`EXDATE;VALUE=DATE:${sorted.map(dateValue).join(',')}`);
    else lines.push(`EXDATE;TZID=${paramValue(e.zone)}:${sorted.map((d) => formatWall(wallAtDay(d) + startTod)).join(',')}`);
  }
  return lines;
}
