// Tolerant ICS import (RFC 5545) for the contract's RRULE subset. Produces
// EventDrafts for one destination calendar; nothing is saved here. Unknown
// components and properties are ignored and nothing is invented: anything the
// contract cannot represent is reported as an issue instead of being guessed.
import { DEFAULT_ZONE, type CalendarId, type EventDraft, type EventKind, type IanaZone, type LocalDate, type Recurrence, type Weekday } from '@synclife/contracts';
import { MS_DAY, MS_MINUTE, WEEKDAY_CODES, daysInMonth, dayOfWall, epochDayToYmd, formatInstant, formatLocalDate, timeOfWall, wallAtDay, ymdToEpochDay } from '../civil';
import { UUID_RE, stableUuid } from '../ids';
import { ALL_KINDS } from '../kinds';
import { LIMITS } from '../validate';
import { isKnownZone, resolveWall, toWall, wallToInstantCompatible } from '../tz';
import { parseContentLine, unescapeText, unfold, type ContentLine } from './text';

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

/** Largest accepted input, in UTF-16 code units (about 10 MB of ASCII). */
export const MAX_ICS_LENGTH = 10_000_000;

const WINDOWS_ZONES: Record<string, string> = {
  'GMT Standard Time': 'Europe/London',
  'Greenwich Standard Time': 'Atlantic/Reykjavik',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Romance Standard Time': 'Europe/Paris',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Central European Standard Time': 'Europe/Warsaw',
  'Eastern Standard Time': 'America/New_York',
  'Central Standard Time': 'America/Chicago',
  'Mountain Standard Time': 'America/Denver',
  'Pacific Standard Time': 'America/Los_Angeles',
  'AUS Eastern Standard Time': 'Australia/Sydney',
  'India Standard Time': 'Asia/Kolkata',
  'China Standard Time': 'Asia/Shanghai',
  'Tokyo Standard Time': 'Asia/Tokyo',
  UTC: 'UTC',
};

interface Component {
  name: string;
  line: number;
  props: ContentLine[];
  children: Component[];
}

type DateValue =
  | { type: 'date'; day: number; line: number }
  | { type: 'date-time'; instant: number; zone: string; mode: 'utc' | 'tzid' | 'floating'; day: number; tod: number; dst: 'none' | 'ambiguous' | 'nonexistent'; line: number };

/**
 * Fixes letter case only ("europe/london" -> "Europe/London"). Links are kept as
 * written, because ICU would turn "Asia/Kolkata" into "Asia/Calcutta".
 */
const canonicalZone = (zone: string): string => {
  try {
    const c = new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone;
    return c.toLowerCase() === zone.toLowerCase() ? c : zone;
  } catch {
    return zone;
  }
};

/** Parses components; unknown ones are kept only as structure and later ignored. */
function parseComponents(text: string, issues: IcsIssue[]): Component[] {
  const roots: Component[] = [];
  const stack: Component[] = [];
  for (const raw of unfold(text)) {
    const cl = parseContentLine(raw);
    if (!cl) {
      issues.push({ severity: 'warning', code: 'malformed_line', line: raw.line, message: 'A line could not be read and was ignored.' });
      continue;
    }
    if (cl.name === 'BEGIN') {
      const c: Component = { name: cl.value.trim().toUpperCase(), line: cl.line, props: [], children: [] };
      if (stack.length > 0) stack[stack.length - 1]!.children.push(c);
      else roots.push(c);
      stack.push(c);
    } else if (cl.name === 'END') {
      const name = cl.value.trim().toUpperCase();
      // Tolerant: close up to the matching component, ignore a stray END.
      const idx = stack.map((c) => c.name).lastIndexOf(name);
      if (idx >= 0) stack.length = idx;
    } else if (stack.length > 0) stack[stack.length - 1]!.props.push(cl);
  }
  return roots;
}

/**
 * Reads an iCalendar stream into EventDrafts for `options.calendarId`.
 * - VEVENTs only; VTODO, VJOURNAL, VALARM and unknown properties are ignored.
 * - DTSTART/DTEND/DURATION as DATE (all-day, DTEND exclusive, default one day),
 *   UTC, TZID or floating local time. Local times are resolved DST-safely
 *   (RFC 5545: a gap time moves forward, an ambiguous time takes the earlier
 *   instant; both are reported as `dst_adjusted` warnings).
 * - TZID: IANA names, the IANA suffix of prefixed names ("/mozilla.org/.../Europe/London"),
 *   the VTIMEZONE's X-LIC-LOCATION, and a few common Windows names. Anything else
 *   is `unknown_timezone` and the event is skipped (never guessed).
 * - RRULE subset: FREQ, INTERVAL, COUNT, UNTIL, BYDAY without ordinals, WKST, and
 *   BYMONTH/BYMONTHDAY only when they repeat DTSTART's. Other rules import the
 *   first instance only, with an `unsupported_recurrence` warning. EXDATE becomes
 *   `exceptions`; RECURRENCE-ID overrides become moved occurrences (`recurrenceOf`)
 *   and their dates are added to the series' exceptions; cancelled overrides
 *   become exceptions; cancelled events are skipped.
 * - A recurring event given in UTC keeps UTC wall-clock times (zone "UTC"), as RFC 5545 expands it.
 * - Zone of all-day and UTC events: X-SYNCLIFE-ZONE when present (our export), else `options.zone`.
 * - Titles, locations and notes longer than the contract limits are truncated with a warning.
 * Never throws for bad content; a non-string input or a missing calendarId throws TypeError.
 */
export function importIcs(text: string, options: IcsImportOptions): IcsImportResult {
  if (typeof text !== 'string') throw new TypeError('importIcs: text must be a string');
  if (typeof options?.calendarId !== 'string' || options.calendarId.length === 0) throw new TypeError('importIcs: options.calendarId is required');
  const issues: IcsIssue[] = [];
  const drafts: EventDraft[] = [];
  if (text.length > MAX_ICS_LENGTH) {
    issues.push({ severity: 'error', code: 'too_large', line: 0, message: 'The file is too large to import.' });
    return { drafts, issues };
  }
  const defaultZone = isKnownZone(options.zone) ? canonicalZone(options.zone) : DEFAULT_ZONE;
  const preserve = options.ids !== 'derive';
  const defaultKind: EventKind = options.defaultKind && ALL_KINDS.has(options.defaultKind) ? options.defaultKind : 'other';
  const maxEvents = Number.isInteger(options.maxEvents) && (options.maxEvents as number) > 0 ? (options.maxEvents as number) : 10_000;

  const roots = parseComponents(text, issues).filter((c) => c.name === 'VCALENDAR');
  if (roots.length === 0) {
    // Line-level noise is meaningless for something that is not a calendar at all.
    return { drafts, issues: [{ severity: 'error', code: 'not_icalendar', line: 0, message: 'This is not an iCalendar (.ics) file.' }] };
  }
  let calendarName: string | undefined;
  const licLocation = new Map<string, string>();
  const vevents: Component[] = [];
  for (const cal of roots) {
    const name = cal.props.find((p) => p.name === 'X-WR-CALNAME');
    if (name && calendarName === undefined) calendarName = unescapeText(name.value).trim();
    for (const c of cal.children) {
      if (c.name === 'VTIMEZONE') {
        const tzid = c.props.find((p) => p.name === 'TZID')?.value.trim();
        const loc = c.props.find((p) => p.name === 'X-LIC-LOCATION')?.value.trim();
        if (tzid && loc) licLocation.set(tzid, loc);
      } else if (c.name === 'VEVENT') vevents.push(c);
    }
  }
  if (vevents.length > maxEvents) {
    issues.push({ severity: 'warning', code: 'too_many_events', line: vevents[maxEvents]!.line, message: `Only the first ${maxEvents} events were read.` });
    vevents.length = maxEvents;
  }

  // --- Time zones -----------------------------------------------------------
  const tzCache = new Map<string, string | null>();
  const resolveTzid = (tzid: string, line: number, uid: string | undefined): string | null => {
    if (tzCache.has(tzid)) return tzCache.get(tzid)!;
    let zone: string | null = null;
    let mapped = false;
    const candidates = [tzid];
    const segs = tzid.split('/').filter((s) => s.length > 0);
    for (const n of [3, 2]) if (segs.length > n) candidates.push(segs.slice(-n).join('/'));
    const lic = licLocation.get(tzid);
    if (lic) candidates.push(lic);
    for (const c of candidates) {
      if (/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(c) && isKnownZone(c)) {
        zone = canonicalZone(c);
        mapped = c !== tzid;
        break;
      }
    }
    if (zone === null && WINDOWS_ZONES[tzid] && isKnownZone(WINDOWS_ZONES[tzid])) {
      zone = WINDOWS_ZONES[tzid]!;
      mapped = true;
    }
    if (zone !== null && mapped) {
      issues.push({ severity: 'warning', code: 'timezone_mapped', line, uid, message: `Time zone "${tzid}" was read as ${zone}.` });
    }
    tzCache.set(tzid, zone);
    return zone;
  };

  const DT_RE = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/;
  /** One DATE or DATE-TIME value; `null` with an issue pushed when unusable. */
  const parseValue = (raw: string, prop: ContentLine, uid: string | undefined, fallbackZone: string): DateValue | null | 'tz' => {
    const m = DT_RE.exec(raw.trim());
    const valueType = prop.params.VALUE?.[0]?.toUpperCase();
    if (!m) return null;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo - 1)) return null;
    const day = ymdToEpochDay(y, mo - 1, d);
    if (m[4] === undefined || valueType === 'DATE') return { type: 'date', day, line: prop.line };
    const [h, mi, s] = [Number(m[4]), Number(m[5]), Math.min(Number(m[6] ?? 0), 59)];
    if (h > 23 || mi > 59) return null;
    const tod = (h * 60 + mi) * MS_MINUTE + s * 1000;
    if (m[7] === 'Z') return { type: 'date-time', instant: wallAtDay(day) + tod, zone: 'UTC', mode: 'utc', day, tod, dst: 'none', line: prop.line };
    const tzid = prop.params.TZID?.[0];
    let zone = fallbackZone;
    let mode: 'tzid' | 'floating' = 'floating';
    if (tzid !== undefined) {
      const z = resolveTzid(tzid, prop.line, uid);
      if (z === null) return 'tz';
      zone = z;
      mode = 'tzid';
    }
    const r = resolveWall(zone, wallAtDay(day) + tod);
    const instant = r.kind === 'unique' ? r.instant : r.kind === 'ambiguous' ? r.earlier : r.shifted;
    return { type: 'date-time', instant, zone, mode, day, tod, dst: r.kind === 'unique' ? 'none' : r.kind, line: prop.line };
  };

  // --- Events ---------------------------------------------------------------
  interface Master {
    draft: EventDraft;
    uid: string;
    startTod: number;
    exceptions: Set<number>;
    recurring: boolean;
  }
  const masters = new Map<string, Master>();
  const ids = new Set<string>();
  const overrideKeys = new Set<string>();
  const pendingOverrides: { c: Component; uid: string }[] = [];

  const prop = (c: Component, name: string) => c.props.find((p) => p.name === name);
  const props = (c: Component, name: string) => c.props.filter((p) => p.name === name);
  const textOf = (c: Component, name: string, limit: number, uid: string): string | undefined => {
    const p = prop(c, name);
    if (!p) return undefined;
    let v = unescapeText(p.value);
    if (name === 'SUMMARY') v = v.trim();
    if (v.length > limit) {
      issues.push({ severity: 'warning', code: 'truncated', line: p.line, uid, message: `${name} was longer than ${limit} characters and was shortened.` });
      v = v.slice(0, limit);
    }
    return v;
  };

  /** Builds the draft body shared by series, single events and moved occurrences. */
  const body = (c: Component, uid: string, recurring: boolean): { draft: Omit<EventDraft, 'id'>; start: DateValue; planned: string } | null => {
    const err = (code: IcsIssueCode, message: string, line = c.line) => {
      issues.push({ severity: 'error', code, line, uid, message });
      return null;
    };
    const dtstart = prop(c, 'DTSTART');
    if (!dtstart) return err('missing_start', 'The event has no start (DTSTART) and was skipped.');
    const start = parseValue(dtstart.value, dtstart, uid, defaultZone);
    if (start === 'tz') return err('unknown_timezone', `Unknown time zone "${dtstart.params.TZID?.[0]}"; the event was skipped.`, dtstart.line);
    if (start === null) return err('invalid_value', 'The start (DTSTART) could not be read; the event was skipped.', dtstart.line);
    if (start.type === 'date-time' && start.dst !== 'none') {
      issues.push({
        severity: 'warning',
        code: 'dst_adjusted',
        line: dtstart.line,
        uid,
        message: start.dst === 'nonexistent' ? 'The start time does not exist (clocks go forward); it was moved forward by the gap.' : 'The start time happens twice (clocks go back); the first one was used.',
      });
    }
    let title = textOf(c, 'SUMMARY', LIMITS.title, uid);
    if (!title) {
      if (typeof options.untitled === 'string' && options.untitled.trim().length > 0) title = options.untitled.trim().slice(0, LIMITS.title);
      else return err('missing_title', 'The event has no title (SUMMARY) and was skipped.');
    }
    // X-SYNCLIFE-ZONE (our own export) names the planning zone when DTSTART has no TZID.
    const xZone = prop(c, 'X-SYNCLIFE-ZONE')?.value.trim();
    const noTzid = start.type === 'date' || start.mode === 'utc';
    const planned = noTzid && xZone && /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(xZone) && isKnownZone(xZone) ? canonicalZone(xZone) : defaultZone;
    const zone = start.type === 'date' ? planned : start.mode === 'utc' ? (recurring ? 'UTC' : planned) : start.zone;

    // End: DTEND, else DURATION, else the RFC default (one day for dates, none for times).
    const dtend = prop(c, 'DTEND');
    const durationProp = prop(c, 'DURATION');
    let timing: { timing: 'timed'; start: string; end: string } | { timing: 'all-day'; startDate: LocalDate; endDate: LocalDate };
    if (start.type === 'date') {
      let endDay = start.day + 1;
      if (dtend) {
        const e = parseValue(dtend.value, dtend, uid, defaultZone);
        if (e !== null && e !== 'tz' && e.type === 'date' && e.day > start.day) endDay = e.day;
        else issues.push({ severity: 'warning', code: 'invalid_end', line: dtend.line, uid, message: 'The end date could not be used; the event lasts one day.' });
      } else if (durationProp) {
        const d = parseDuration(durationProp.value);
        if (d && d.ms === 0 && d.days > 0) endDay = start.day + d.days;
        else issues.push({ severity: 'warning', code: 'invalid_end', line: durationProp.line, uid, message: 'The duration could not be used; the event lasts one day.' });
      }
      timing = { timing: 'all-day', startDate: formatLocalDate(start.day), endDate: formatLocalDate(endDay) };
    } else {
      let end: number | null = null;
      if (dtend) {
        const e = parseValue(dtend.value, dtend, uid, start.mode === 'floating' ? defaultZone : start.zone);
        if (e === 'tz') return err('unknown_timezone', `Unknown time zone "${dtend.params.TZID?.[0]}"; the event was skipped.`, dtend.line);
        if (e === null || e.type !== 'date-time') return err('invalid_end', 'The end (DTEND) could not be read; the event was skipped.', dtend.line);
        end = e.instant;
      } else if (durationProp) {
        const d = parseDuration(durationProp.value);
        if (!d) return err('invalid_end', 'The duration could not be read; the event was skipped.', durationProp.line);
        const z = start.mode === 'utc' ? 'UTC' : start.zone;
        const base = d.days > 0 ? wallToInstantCompatible(z, toWall(z, start.instant) + d.days * MS_DAY) : start.instant;
        end = base + d.ms;
      }
      if (end === null || end === start.instant) return err('zero_duration', 'The event has no length (no end or duration); it was skipped.');
      if (end < start.instant) return err('invalid_end', 'The event ends before it starts; it was skipped.', dtend?.line ?? c.line);
      timing = { timing: 'timed', start: formatInstant(start.instant), end: formatInstant(end) };
    }

    const kindProp = prop(c, 'X-SYNCLIFE-KIND')?.value.trim().toLowerCase();
    const kind: EventKind = kindProp && ALL_KINDS.has(kindProp as EventKind) ? (kindProp as EventKind) : defaultKind;
    const draft = { calendarId: options.calendarId, title, kind, ...timing, zone } as Omit<EventDraft, 'id'>;
    const location = textOf(c, 'LOCATION', LIMITS.location, uid);
    if (location !== undefined && location.length > 0) draft.location = location;
    const notes = textOf(c, 'DESCRIPTION', LIMITS.notes, uid);
    if (notes !== undefined && notes.length > 0) draft.notes = notes;
    const code = prop(c, 'X-SYNCLIFE-SHIFT-CODE');
    if (code) {
      const v = unescapeText(code.value).trim();
      if (v.length >= 1 && v.length <= LIMITS.shiftCode) draft.shiftCode = v;
      else issues.push({ severity: 'warning', code: 'ignored_value', line: code.line, uid, message: 'The shift code was not usable and was ignored.' });
    }
    const brk = prop(c, 'X-SYNCLIFE-BREAK-MINUTES');
    if (brk) {
      const v = Number(brk.value.trim());
      const length = timing.timing === 'timed' ? (Date.parse(timing.end) - Date.parse(timing.start)) / MS_MINUTE : Number.POSITIVE_INFINITY;
      if (/^\d+$/.test(brk.value.trim()) && v <= LIMITS.breakMinutes && v < length) draft.breakMinutes = v;
      else issues.push({ severity: 'warning', code: 'ignored_value', line: brk.line, uid, message: 'The break length was not usable and was ignored.' });
    }
    return { draft, start, planned };
  };

  const register = (draft: EventDraft, line: number, uid: string): boolean => {
    if (ids.has(draft.id)) {
      issues.push({ severity: 'error', code: 'duplicate_uid', line, uid, message: 'Another event in the file has the same identity; this copy was skipped.' });
      return false;
    }
    ids.add(draft.id);
    drafts.push(draft);
    return true;
  };

  for (const c of vevents) {
    let uid = prop(c, 'UID')?.value.trim() ?? '';
    if (uid.length === 0) {
      uid = `no-uid:${prop(c, 'DTSTART')?.value ?? ''}:${prop(c, 'SUMMARY')?.value ?? ''}`;
      issues.push({ severity: 'warning', code: 'missing_uid', line: c.line, message: 'The event has no UID; an identity was derived from its start and title.' });
    }
    if (prop(c, 'RECURRENCE-ID')) {
      pendingOverrides.push({ c, uid });
      continue;
    }
    if (prop(c, 'STATUS')?.value.trim().toUpperCase() === 'CANCELLED') {
      issues.push({ severity: 'warning', code: 'cancelled', line: c.line, uid, message: 'A cancelled event was not imported.' });
      continue;
    }
    if (masters.has(uid)) {
      issues.push({ severity: 'error', code: 'duplicate_uid', line: c.line, uid, message: 'Another event in the file has the same UID; this copy was skipped.' });
      continue;
    }
    const rrules = props(c, 'RRULE');
    const b = body(c, uid, rrules.length > 0);
    if (!b) continue;
    const id = preserve && UUID_RE.test(uid) ? uid.toLowerCase() : stableUuid('ics', options.calendarId, uid);
    const draft = { id, ...b.draft } as EventDraft;
    const startDay = b.start.type === 'date' ? b.start.day : dayOfWall(toWall(draft.zone, b.start.instant));
    const startTod = b.start.type === 'date' ? 0 : timeOfWall(toWall(draft.zone, b.start.instant));
    let recurring = false;
    const exceptions = new Set<number>();
    if (rrules.length > 0) {
      const unsupported = (why: string, line: number) =>
        issues.push({ severity: 'warning', code: 'unsupported_recurrence', line, uid, message: `${why} Only the first occurrence was imported.` });
      if (rrules.length > 1) unsupported('The event has several repeat rules.', rrules[1]!.line);
      else {
        const r = parseRrule(rrules[0]!.value, startDay, startTod, draft.zone, b.start, (v, p) => parseValue(v, p, uid, draft.zone), rrules[0]!);
        if (typeof r === 'string') unsupported(r, rrules[0]!.line);
        else if (r !== null) {
          recurring = true;
          draft.recurrence = r;
          for (const ex of props(c, 'EXDATE')) {
            for (const v of ex.value.split(',')) {
              const d = parseValue(v, ex, uid, draft.zone);
              if (d === null || d === 'tz') {
                issues.push({ severity: 'warning', code: 'ignored_value', line: ex.line, uid, message: 'An excluded date could not be read and was ignored.' });
                continue;
              }
              // Exceptions are local start dates in the series zone.
              if (d.type === 'date' || (draft.timing === 'all-day' && d.mode !== 'utc')) exceptions.add(d.day);
              else exceptions.add(dayOfWall(toWall(draft.zone, d.instant)));
            }
          }
          const rdate = prop(c, 'RDATE');
          if (rdate) issues.push({ severity: 'warning', code: 'unsupported_recurrence', line: rdate.line, uid, message: 'Extra dates (RDATE) are not supported and were not imported.' });
        }
      }
    }
    // A UTC start keeps UTC wall-clock times only when it actually repeats.
    if (!recurring && b.start.type === 'date-time' && b.start.mode === 'utc') draft.zone = b.planned;
    if (!register(draft, c.line, uid)) continue;
    masters.set(uid, { draft, uid, startTod, exceptions, recurring });
  }

  for (const { c, uid } of pendingOverrides) {
    const ridProp = prop(c, 'RECURRENCE-ID')!;
    const master = masters.get(uid);
    const cancelled = prop(c, 'STATUS')?.value.trim().toUpperCase() === 'CANCELLED';
    if (ridProp.params.RANGE?.[0]?.toUpperCase() === 'THISANDFUTURE') {
      issues.push({ severity: 'warning', code: 'unsupported_recurrence', line: ridProp.line, uid, message: 'A change to "this and all future" occurrences is not supported; only the one occurrence was changed.' });
    }
    if (!master || !master.recurring) {
      if (cancelled) {
        issues.push({ severity: 'warning', code: 'cancelled', line: c.line, uid, message: 'A cancelled occurrence of an unknown series was ignored.' });
        continue;
      }
      issues.push({ severity: 'warning', code: 'orphan_override', line: c.line, uid, message: 'A changed occurrence has no repeating event in the file; it was imported on its own.' });
      const b = body(c, uid, false);
      if (!b) continue;
      const own = prop(c, 'X-SYNCLIFE-EVENT-ID')?.value.trim() ?? '';
      const id = preserve && UUID_RE.test(own) ? own.toLowerCase() : stableUuid('ics', options.calendarId, uid, 'rid', ridProp.value.trim());
      register({ id, ...b.draft } as EventDraft, c.line, uid);
      continue;
    }
    const zone = master.draft.zone;
    const rid = parseValue(ridProp.value, ridProp, uid, zone);
    if (rid === null || rid === 'tz') {
      issues.push({ severity: 'error', code: 'invalid_value', line: ridProp.line, uid, message: 'The changed occurrence does not say which occurrence it replaces; it was skipped.' });
      continue;
    }
    const originalDay = rid.type === 'date' ? rid.day : master.draft.timing === 'all-day' && rid.mode !== 'utc' ? rid.day : dayOfWall(toWall(zone, rid.instant));
    const key = `${uid}|${originalDay}`;
    if (overrideKeys.has(key)) {
      issues.push({ severity: 'error', code: 'duplicate_uid', line: c.line, uid, message: 'The same occurrence was changed twice; the second change was skipped.' });
      continue;
    }
    overrideKeys.add(key);
    master.exceptions.add(originalDay);
    if (cancelled) continue;
    const b = body(c, uid, false);
    if (!b) continue;
    if (prop(c, 'RRULE')) issues.push({ severity: 'warning', code: 'ignored_value', line: prop(c, 'RRULE')!.line, uid, message: 'A changed occurrence cannot repeat; its repeat rule was ignored.' });
    const own = prop(c, 'X-SYNCLIFE-EVENT-ID')?.value.trim() ?? '';
    const originalStartDate = formatLocalDate(originalDay);
    const id = preserve && UUID_RE.test(own) ? own.toLowerCase() : stableUuid('ics', options.calendarId, uid, 'rid', originalStartDate);
    register({ id, ...b.draft, recurrenceOf: { seriesId: master.draft.id, originalStartDate } } as EventDraft, c.line, uid);
  }

  for (const m of masters.values()) {
    if (m.recurring && m.exceptions.size > 0 && m.draft.recurrence) {
      m.draft.recurrence.exceptions = [...m.exceptions].sort((a, b) => a - b).map(formatLocalDate);
    }
  }
  const result: IcsImportResult = { drafts, issues };
  if (calendarName !== undefined) result.calendarName = calendarName;
  return result;
}

/** RFC 5545 DURATION: nominal days (weeks, days) and exact time (hours, minutes, seconds). */
export function parseDuration(value: string): { days: number; ms: number } | null {
  const m = /^\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim().toUpperCase());
  if (!m || value.trim().toUpperCase().endsWith('T') || m.slice(1).every((x) => x === undefined)) return null;
  const n = (i: number) => Number(m[i] ?? 0);
  return { days: n(1) * 7 + n(2), ms: ((n(3) * 60 + n(4)) * 60 + n(5)) * 1000 };
}

const FREQS: Record<string, Recurrence['freq']> = { DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' };

/**
 * Parses an RRULE value into the contract subset. Returns null when the rule
 * yields only DTSTART (UNTIL before the start), or a reason string when unsupported.
 */
function parseRrule(
  value: string,
  startDay: number,
  startTod: number,
  zone: string,
  start: DateValue,
  parseDate: (v: string, p: ContentLine) => DateValue | null | 'tz',
  rruleProp: ContentLine,
): Recurrence | null | string {
  const parts = new Map<string, string>();
  for (const part of value.split(';')) {
    if (part.trim().length === 0) continue;
    const eq = part.indexOf('=');
    if (eq < 0) return 'The repeat rule could not be read.';
    parts.set(part.slice(0, eq).trim().toUpperCase(), part.slice(eq + 1).trim());
  }
  const freq = FREQS[(parts.get('FREQ') ?? '').toUpperCase()];
  if (!freq) return 'Only daily, weekly, monthly and yearly repeats are supported.';
  const r: Recurrence = { freq, interval: 1 };
  const { month0, day } = epochDayToYmd(startDay);
  let byday: Weekday[] | undefined;
  let otherWeekStart = false;
  for (const [k, v] of parts) {
    switch (k) {
      case 'FREQ':
        break;
      case 'INTERVAL': {
        const n = Number(v);
        if (!/^\d+$/.test(v) || n < 1 || n > LIMITS.interval) return `The repeat interval must be 1 to ${LIMITS.interval}.`;
        r.interval = n;
        break;
      }
      case 'COUNT': {
        const n = Number(v);
        if (!/^\d+$/.test(v) || n < 1 || n > LIMITS.count) return `The number of repeats must be 1 to ${LIMITS.count}.`;
        r.count = n;
        break;
      }
      case 'BYDAY': {
        const days = v.toUpperCase().split(',').map((x) => x.trim());
        if (!days.every((d) => (WEEKDAY_CODES as readonly string[]).includes(d))) return 'Repeats on "the first/last weekday" are not supported.';
        byday = days as Weekday[];
        break;
      }
      case 'WKST':
        if (!(WEEKDAY_CODES as readonly string[]).includes(v.toUpperCase())) return 'The week start could not be read.';
        otherWeekStart = v.toUpperCase() !== 'MO';
        break;
      case 'BYMONTHDAY':
        if (!(freq === 'monthly' || freq === 'yearly') || Number(v) !== day || parts.has('BYDAY')) return 'Repeats on other days of the month are not supported.';
        break;
      case 'BYMONTH':
        if (freq !== 'yearly' || Number(v) !== month0 + 1 || parts.has('BYDAY')) return 'Repeats in other months are not supported.';
        break;
      case 'UNTIL':
        break;
      default:
        if (k.startsWith('X-')) break;
        return `The repeat rule uses ${k}, which is not supported.`;
    }
  }
  if (byday) r.byWeekday = byday;
  if (otherWeekStart && freq === 'weekly' && r.interval > 1 && (byday?.length ?? 0) > 1) return 'Fortnightly repeats with a week start other than Monday are not supported.';
  const untilRaw = parts.get('UNTIL');
  if (untilRaw !== undefined) {
    if (r.count !== undefined) return 'The repeat rule has both an end date and a number of repeats.';
    const u = parseDate(untilRaw, { ...rruleProp, params: {} });
    if (u === null || u === 'tz') return 'The repeat end date could not be read.';
    let last: number;
    if (u.type === 'date') last = u.day;
    else if (start.type === 'date') last = u.mode === 'utc' ? dayOfWall(toWall(zone, u.instant)) : u.day;
    else {
      const untilInstant = u.mode === 'utc' ? u.instant : wallToInstantCompatible(zone, wallAtDay(u.day) + u.tod);
      last = dayOfWall(toWall(zone, untilInstant));
      if (wallToInstantCompatible(zone, wallAtDay(last) + startTod) > untilInstant) last -= 1;
    }
    if (last < startDay) return null;
    r.until = formatLocalDate(last);
  }
  return r;
}
