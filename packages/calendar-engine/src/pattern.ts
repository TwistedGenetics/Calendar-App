// Rota pattern intelligence: find a repeating cycle in one partner's shifts and
// propose (never create) future shifts from it. Pure and deterministic.
//
// Each local day in the observed span gets a label: the set of shifts starting
// that day (code, wall-clock start and end, kind), "OFF" for a rest day (no
// shift, or only a rest marker) or a wildcard for leave. For each candidate
// period P the days P apart are compared; agreement is corrected for chance
// (Cohen's kappa, from the label frequencies) so that "mostly OFF" rotas do not
// look periodic by accident, then scaled by how many whole cycles were seen.
import type { CalendarId, DateRange, EventDraft, EventKind, IanaZone, LocalDate, LocalTime, Occurrence } from '@synclife/contracts';
import { MS_MINUTE, dayOfWall, formatInstant, formatLocalDate, formatLocalTime, parseLocalDate, parseLocalTime, timeOfWall, wallAtDay } from './civil';
import { stableUuid } from './ids';
import { WORK_KINDS } from './kinds';
import { isKnownZone, resolveWall, toWall } from './tz';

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

const WILDCARD = '*';
const OFF = 'OFF';
const round3 = (x: number) => Math.round(x * 1000) / 1000;

/** Evidence factor: 2 cycles 0.6, 3 cycles 0.8, 4 or more 1.0 (linear in between). */
const evidenceFactor = (cycles: number): number => (cycles < 2 ? 0 : Math.min(1, 0.6 + 0.2 * (cycles - 2)));

interface ShiftObs {
  sig: string;
  shift: PatternShift;
  start: number;
}

function shiftOf(o: Occurrence, zone: string, s: number, e: number): ShiftObs {
  const sw = toWall(zone, s);
  const ew = toWall(zone, e);
  const startTime = formatLocalTime(Math.floor(timeOfWall(sw) / MS_MINUTE));
  const endTime = formatLocalTime(Math.floor(timeOfWall(ew) / MS_MINUTE));
  const endDayOffset = dayOfWall(ew) - dayOfWall(sw);
  const code = typeof o.shiftCode === 'string' && o.shiftCode.length > 0 ? o.shiftCode : undefined;
  const shift: PatternShift = { title: o.title, kind: o.kind, startTime, endTime, endDayOffset };
  if (code !== undefined) shift.shiftCode = code;
  if (Number.isInteger(o.breakMinutes)) shift.breakMinutes = o.breakMinutes;
  if (typeof o.location === 'string' && o.location.length > 0) shift.location = o.location;
  return { sig: `${code ?? ''}|${startTime}|${endTime}|${endDayOffset}|${o.kind}`, shift, start: s };
}

/**
 * Looks for a repeating cycle in the `shift`/`work` occurrences of `calendarId`.
 * - Observed span: first to last day with a shift, work block, rest or leave
 *   entry (or `options.range`). Days in the span without a shift are rest days;
 *   leave days are ignored when comparing. Nothing outside the span is assumed.
 * - Every period from minPeriodDays to maxPeriodDays with at least `minCycles`
 *   whole cycles is scored; the best is reduced to its shortest repeating part
 *   (a 14-day result that is two identical weeks becomes 7 days).
 * - The template for each cycle day is the most common observation (ties: the
 *   most recent), with its agreement and the dates that differ.
 * Deterministic; input order does not matter. Throws RangeError for invalid options.
 */
export function detectShiftPattern(occurrences: Occurrence[], calendarId: CalendarId, options?: DetectOptions): PatternDetection {
  const minP = options?.minPeriodDays ?? 1;
  const maxP = options?.maxPeriodDays ?? 56;
  const minCycles = Math.max(2, options?.minCycles ?? 2);
  const minConfidence = options?.minConfidence ?? 0.5;
  if (!Number.isInteger(minP) || minP < 1 || !Number.isInteger(maxP) || maxP < minP) throw new RangeError('detectShiftPattern: period bounds must be whole numbers with 1 <= min <= max');
  if (!Number.isFinite(minCycles) || !Number.isFinite(minConfidence)) throw new RangeError('detectShiftPattern: minCycles and minConfidence must be numbers');

  const mine = (occurrences ?? []).filter((o) => o && o.calendarId === calendarId);
  let zone = options?.zone;
  if (zone === undefined) {
    const counts = new Map<string, number>();
    for (const o of mine) if (isKnownZone(o.zone)) counts.set(o.zone, (counts.get(o.zone) ?? 0) + 1);
    zone = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
  }
  if (zone === undefined) return { status: 'none', reason: 'no_shifts', observedDays: 0 };
  if (!isKnownZone(zone)) throw new RangeError(`detectShiftPattern: unknown time zone ${String(zone)}`);
  let rangeFrom: number | null = null;
  let rangeTo: number | null = null;
  if (options?.range) {
    rangeFrom = parseLocalDate(options.range.startDate);
    rangeTo = parseLocalDate(options.range.endDate);
    if (rangeFrom === null || rangeTo === null) throw new RangeError('detectShiftPattern: range dates must be YYYY-MM-DD');
  }

  // Per local day: shifts, leave, rest.
  const shiftsByDay = new Map<number, ShiftObs[]>();
  const leave = new Set<number>();
  const marked = new Set<number>();
  const seen = new Set<string>();
  for (const o of mine) {
    const s = Date.parse(o.start);
    const e = Date.parse(o.end);
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue;
    const key = `${o.eventId}|${s}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const day = o.allDay ? (parseLocalDate(o.occurrenceDate) ?? dayOfWall(toWall(zone, s))) : dayOfWall(toWall(zone, s));
    if (rangeFrom !== null && rangeTo !== null && (day < rangeFrom || day >= rangeTo)) continue;
    if (o.kind === 'leave') {
      // Multi-day leave covers every day it spans.
      const endDay = o.allDay ? dayOfWall(toWall(zone, e - 1)) : day;
      for (let d = day; d <= endDay; d++) leave.add(d);
      marked.add(day);
      marked.add(endDay);
    } else if (o.kind === 'rest') {
      marked.add(day);
    } else if (!o.allDay && WORK_KINDS.has(o.kind)) {
      const obs = shiftOf(o, zone, s, e);
      const list = shiftsByDay.get(day);
      if (list) list.push(obs);
      else shiftsByDay.set(day, [obs]);
      marked.add(day);
    }
  }
  if (shiftsByDay.size === 0) return { status: 'none', reason: 'no_shifts', observedDays: 0 };
  const first = rangeFrom ?? Math.min(...marked);
  const last = rangeTo !== null ? rangeTo - 1 : Math.max(...marked);
  const n = last - first + 1;

  const labels: string[] = [];
  for (let d = first; d <= last; d++) {
    const list = shiftsByDay.get(d);
    if (leave.has(d)) labels.push(WILDCARD);
    else if (!list) labels.push(OFF);
    else labels.push([...new Set(list.map((x) => x.sig))].sort().join('+'));
  }
  const valid = labels.filter((l) => l !== WILDCARD);
  const freq = new Map<string, number>();
  for (const l of valid) freq.set(l, (freq.get(l) ?? 0) + 1);
  const chance = valid.length === 0 ? 1 : [...freq.values()].reduce((s, c) => s + (c / valid.length) ** 2, 0);

  const scoreFor = (P: number) => {
    let compared = 0;
    let matched = 0;
    for (let d = 0; d + P < n; d++) {
      const a = labels[d]!;
      const b = labels[d + P]!;
      if (a === WILDCARD || b === WILDCARD) continue;
      compared++;
      if (a === b) matched++;
    }
    const agreement = compared === 0 ? 0 : matched / compared;
    const kappa = chance >= 1 ? (agreement === 1 ? 1 : 0) : (agreement - chance) / (1 - chance);
    const cycles = n / P;
    const confidence = compared < Math.min(P, n - P) ? 0 : Math.max(0, kappa) * evidenceFactor(cycles);
    return { P, compared, matched, agreement, kappa, cycles, confidence };
  };

  const candidates: ReturnType<typeof scoreFor>[] = [];
  for (let P = minP; P <= maxP && P * minCycles <= n; P++) candidates.push(scoreFor(P));
  if (candidates.length === 0) return { status: 'none', reason: 'not_enough_data', observedDays: n };
  const ranked = [...candidates].sort((a, b) => b.confidence - a.confidence || a.P - b.P);
  let best = ranked[0]!;

  // Majority template for a period.
  const template = (P: number) => {
    const out: { label: string | null; observed: number; matches: number }[] = [];
    for (let i = 0; i < P; i++) {
      const counts = new Map<string, { c: number; lastIdx: number }>();
      let observed = 0;
      for (let d = i; d < n; d += P) {
        const l = labels[d]!;
        if (l === WILDCARD) continue;
        observed++;
        const x = counts.get(l);
        counts.set(l, { c: (x?.c ?? 0) + 1, lastIdx: d });
      }
      const top = [...counts.entries()].sort((a, b) => b[1].c - a[1].c || b[1].lastIdx - a[1].lastIdx)[0];
      out.push({ label: top?.[0] ?? null, observed, matches: top?.[1].c ?? 0 });
    }
    return out;
  };

  // Reduce to the shortest repeating part (harmonics of the true cycle score just as well).
  const t0 = template(best.P);
  for (let q = minP; q < best.P; q++) {
    if (best.P % q !== 0) continue;
    const periodic = t0.every((x, i) => {
      const y = t0[(i + q) % best.P]!;
      return x.label === null || y.label === null || x.label === y.label;
    });
    if (periodic) {
      const reduced = candidates.find((c) => c.P === q);
      if (reduced && reduced.confidence > 0) best = reduced;
      break;
    }
  }
  if (best.confidence < minConfidence) {
    return { status: 'none', reason: 'no_repeating_cycle', observedDays: n, bestConfidence: round3(best.confidence), bestPeriodDays: best.P };
  }

  const P = best.P;
  const t = template(P);
  // Most recent observation of each signature supplies title, location and break.
  const latest = new Map<string, PatternShift>();
  const allObs = [...shiftsByDay.values()].flat().sort((a, b) => a.start - b.start);
  for (const o of allObs) latest.set(o.sig, o.shift);
  const days: PatternDay[] = t.map((x, i) => {
    const sigs = x.label === null || x.label === OFF ? [] : x.label.split('+');
    return {
      offset: i,
      shifts: sigs.map((s) => ({ ...latest.get(s)! })).sort((a, b) => (a.startTime < b.startTime ? -1 : a.startTime > b.startTime ? 1 : 0)),
      observed: x.observed,
      agreement: x.observed === 0 ? 0 : round3(x.matches / x.observed),
    };
  });
  const mismatches: LocalDate[] = [];
  const leaveDays: LocalDate[] = [];
  for (let d = 0; d < n; d++) {
    const l = labels[d]!;
    if (l === WILDCARD) leaveDays.push(formatLocalDate(first + d));
    else if (t[d % P]!.label !== l) mismatches.push(formatLocalDate(first + d));
  }
  const alternatives = ranked
    .filter((c) => c.P !== P && c.confidence > 0)
    .slice(0, 3)
    .map((c) => ({ periodDays: c.P, confidence: round3(c.confidence) }));
  return {
    status: 'found',
    pattern: {
      calendarId,
      zone,
      periodDays: P,
      anchorDate: formatLocalDate(first),
      days,
      confidence: round3(best.confidence),
      evidence: {
        observedFrom: formatLocalDate(first),
        observedUntil: formatLocalDate(last),
        cycles: Math.round((n / P) * 100) / 100,
        comparedDays: best.compared,
        matchedDays: best.matched,
        agreement: round3(best.agreement),
        chanceAgreement: round3(chance),
        kappa: round3(best.kappa),
        mismatches,
        leaveDays,
      },
      alternatives,
    },
  };
}

/**
 * Proposes the pattern's shifts for each local date in [range.startDate, range.endDate).
 * - Returns predictions only: drafts are never saved here, and each is wrapped in
 *   a `PredictedShift` with `prediction: true` and its confidence.
 * - Nothing is proposed when pattern.confidence < minConfidence (`low_confidence`),
 *   on dates that already have a shift/work/rest/leave entry on the calendar
 *   (`existing`), on cycle days never observed, for example always on leave
 *   (`unobserved`: unknown, never assumed to be rest), or observed with agreement
 *   below `minDayAgreement` (`low_agreement`). Rest days produce nothing.
 * - Wall-clock times are resolved in the pattern zone: a time in a DST gap moves
 *   forward (`adjusted: true`), an ambiguous time takes the earlier instant, so a
 *   21:00-07:00 night is 9 h or 11 h on clock-change nights.
 * - Draft ids are stable (same pattern, date and shift give the same id).
 * Throws RangeError for a malformed range or one longer than `maxDays`.
 */
export function projectPattern(pattern: ShiftPattern, range: DateRange, options?: ProjectOptions): Projection {
  const from = parseLocalDate(range?.startDate);
  const to = parseLocalDate(range?.endDate);
  if (from === null || to === null) throw new RangeError('projectPattern: range dates must be YYYY-MM-DD');
  const maxDays = options?.maxDays ?? 366;
  if (to - from > maxDays) throw new RangeError(`projectPattern: range longer than ${maxDays} days`);
  const anchor = parseLocalDate(pattern?.anchorDate);
  const P = pattern?.periodDays;
  if (anchor === null || !Number.isInteger(P) || P < 1 || !Array.isArray(pattern.days) || pattern.days.length !== P) {
    throw new RangeError('projectPattern: malformed pattern');
  }
  if (!isKnownZone(pattern.zone)) throw new RangeError(`projectPattern: unknown time zone ${String(pattern.zone)}`);
  const minConfidence = options?.minConfidence ?? 0.5;
  const minDayAgreement = options?.minDayAgreement ?? 0.5;
  const result: Projection = { status: 'ok', predictions: [], skipped: [] };
  if (!(pattern.confidence >= minConfidence)) return { ...result, status: 'low_confidence' };

  const zone = pattern.zone;
  const busy = new Set<number>();
  for (const o of options?.existing ?? []) {
    if (!o || o.calendarId !== pattern.calendarId) continue;
    if (!(WORK_KINDS.has(o.kind) || o.kind === 'rest' || o.kind === 'leave')) continue;
    const s = Date.parse(o.start);
    const e = Date.parse(o.end);
    if (!Number.isFinite(s) || !Number.isFinite(e)) continue;
    if (o.allDay) {
      const sd = parseLocalDate(o.occurrenceDate) ?? dayOfWall(toWall(zone, s));
      const ed = Math.max(sd, dayOfWall(toWall(zone, e - 1)));
      for (let d = sd; d <= ed; d++) busy.add(d);
    } else busy.add(dayOfWall(toWall(zone, s)));
  }

  for (let d = from; d < to; d++) {
    const cycleDay = (((d - anchor) % P) + P) % P;
    const day = pattern.days[cycleDay]!;
    const date = formatLocalDate(d);
    // A cycle day never seen (only leave there) is unknown, not a rest day.
    if (day.observed === 0) {
      if (!busy.has(d)) result.skipped.push({ date, reason: 'unobserved' });
      continue;
    }
    if (!Array.isArray(day.shifts) || day.shifts.length === 0) continue;
    if (busy.has(d)) {
      result.skipped.push({ date, reason: 'existing' });
      continue;
    }
    if (day.agreement < minDayAgreement) {
      result.skipped.push({ date, reason: 'low_agreement' });
      continue;
    }
    for (const sh of day.shifts) {
      const st = parseLocalTime(sh.startTime);
      const et = parseLocalTime(sh.endTime);
      if (st === null || et === null) continue;
      const rs = resolveWall(zone, wallAtDay(d) + st * MS_MINUTE);
      const re = resolveWall(zone, wallAtDay(d + (sh.endDayOffset ?? 0)) + et * MS_MINUTE);
      const pick = (r: ReturnType<typeof resolveWall>) => (r.kind === 'unique' ? r.instant : r.kind === 'ambiguous' ? r.earlier : r.shifted);
      const start = pick(rs);
      const end = pick(re);
      if (end <= start) continue;
      const draft: EventDraft = {
        id: stableUuid('prediction', pattern.calendarId, date, sh.shiftCode ?? '', sh.startTime, sh.endTime, String(sh.endDayOffset), sh.kind),
        calendarId: pattern.calendarId,
        title: sh.title,
        kind: sh.kind,
        timing: 'timed',
        start: formatInstant(start),
        end: formatInstant(end),
        zone,
      };
      if (sh.shiftCode !== undefined) draft.shiftCode = sh.shiftCode;
      if (sh.breakMinutes !== undefined && sh.breakMinutes * MS_MINUTE < end - start) draft.breakMinutes = sh.breakMinutes;
      if (sh.location !== undefined) draft.location = sh.location;
      result.predictions.push({
        prediction: true,
        date,
        cycleDay,
        confidence: round3(pattern.confidence * day.agreement),
        draft,
        adjusted: rs.kind === 'nonexistent' || re.kind === 'nonexistent',
      });
    }
  }
  return result;
}
