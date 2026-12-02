// Date header parsing and resolution. A header is a line of day numbers and/or
// dates (optionally with a separate weekday line). Month and year come from the
// header itself, then from nearby context lines ("December 2026", "w/c 7 Dec 2026"),
// and only as a last resort from the import date, which always produces an
// `ambiguous_date` warning. Dates that cannot be determined stay null.
import type { LocalDate, RotaWarning } from '@synclife/contracts';
import { addDays, daysInMonth, diffDays, formatHuman, isValidYmd, MONTH_NAMES, parseLocalDate, toLocalDate, weekdayOf, type WeekdayIndex, type Ymd } from './dates';
import { cleanText } from './text';
import type { Word } from './words';

const WEEKDAY_WORDS: Record<string, WeekdayIndex> = {
  MON: 0, MONDAY: 0,
  TUE: 1, TUES: 1, TUESDAY: 1,
  WED: 2, WEDS: 2, WEDNESDAY: 2,
  THU: 3, THUR: 3, THURS: 3, THURSDAY: 3,
  FRI: 4, FRIDAY: 4,
  SAT: 5, SATURDAY: 5,
  SUN: 6, SUNDAY: 6,
};

const MONTH_WORDS: Record<string, number> = {
  JAN: 1, JANUARY: 1, FEB: 2, FEBRUARY: 2, MAR: 3, MARCH: 3, APR: 4, APRIL: 4, MAY: 5, JUN: 6, JUNE: 6, JUL: 7, JULY: 7,
  AUG: 8, AUGUST: 8, SEP: 9, SEPT: 9, SEPTEMBER: 9, OCT: 10, OCTOBER: 10, NOV: 11, NOVEMBER: 11, DEC: 12, DECEMBER: 12,
};

export const weekdayWord = (t: string): WeekdayIndex | null => WEEKDAY_WORDS[t.toUpperCase().replace(/[.,:]$/, '')] ?? null;
export const monthWord = (t: string): number | null => MONTH_WORDS[t.toUpperCase().replace(/[.,:]$/, '')] ?? null;

const fullYear = (y: string): number => (y.length === 2 ? 2000 + Number(y) : Number(y));

/** What a single header word says about a date. */
interface WordInfo {
  weekday?: WeekdayIndex;
  day?: number;
  month?: number;
  year?: number;
  /** "03/04": order not yet known. */
  numeric?: { a: number; b: number; y?: number };
  monthOnly?: boolean;
  yearOnly?: boolean;
}

export function classifyHeaderWord(raw: string): WordInfo | null {
  const t = cleanText(raw).replace(/[,;:]+$/, '').replace(/^[(\[]|[)\]]$/g, '');
  if (!t) return null;
  let m: RegExpExecArray | null;
  const wd = weekdayWord(t);
  if (wd !== null) return { weekday: wd };
  if ((m = /^([A-Za-z]{3,9})\.?[\s\-]?(\d{1,2})(?:st|nd|rd|th)?$/.exec(t)) && weekdayWord(m[1]!) !== null) {
    const day = Number(m[2]);
    return day >= 1 && day <= 31 ? { weekday: weekdayWord(m[1]!)!, day } : null;
  }
  if ((m = /^(\d{1,2})(?:st|nd|rd|th)?$/.exec(t))) {
    const day = Number(m[1]);
    return day >= 1 && day <= 31 ? { day } : null;
  }
  if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t))) return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
  if ((m = /^(\d{1,2})[/.\-](\d{1,2})(?:[/.\-](\d{2}|\d{4}))?$/.exec(t))) {
    const info: WordInfo = { numeric: { a: Number(m[1]), b: Number(m[2]) } };
    if (m[3]) info.numeric!.y = fullYear(m[3]);
    return info;
  }
  if ((m = /^(\d{1,2})(?:st|nd|rd|th)?[\s\-.]?([A-Za-z]{3,9})\.?(?:[\s\-.,]?(\d{2}|\d{4}))?$/.exec(t)) && monthWord(m[2]!) !== null) {
    const info: WordInfo = { day: Number(m[1]), month: monthWord(m[2]!)! };
    if (m[3]) info.year = fullYear(m[3]);
    return info;
  }
  if ((m = /^([A-Za-z]{3,9})\.?[\s\-]?(\d{1,2})(?:st|nd|rd|th)?$/.exec(t)) && monthWord(m[1]!) !== null) {
    return { month: monthWord(m[1]!)!, day: Number(m[2]) };
  }
  if (monthWord(t) !== null) return { month: monthWord(t)!, monthOnly: true };
  if (/^(19|20)\d{2}$/.test(t)) return { year: Number(t), yearOnly: true };
  return null;
}

/** One date column as printed in the header (before resolution). */
export interface HeaderCell {
  words: Word[];
  weekday: WeekdayIndex | null;
  day: number | null;
  month: number | null;
  year: number | null;
  numeric: { a: number; b: number; y?: number } | null;
}

export const cellX = (c: { words: Word[] }) => {
  const x0 = Math.min(...c.words.map((w) => w.bbox.x0));
  const x1 = Math.max(...c.words.map((w) => w.bbox.x1));
  return { x0, x1, cx: (x0 + x1) / 2 };
};

/** Groups the words of one line into header cells by reading order. */
export function parseHeaderCells(words: Word[], lineHeight: number): HeaderCell[] {
  const cells: HeaderCell[] = [];
  let cur: HeaderCell | null = null;
  let prev: Word | null = null;
  const close = () => {
    if (cur && (cur.day !== null || cur.numeric !== null || cur.weekday !== null)) cells.push(cur);
    cur = null;
  };
  const fresh = (w: Word): HeaderCell => ({ words: [w], weekday: null, day: null, month: null, year: null, numeric: null });
  for (const w of words) {
    const info = classifyHeaderWord(w.text);
    const near = prev !== null && w.bbox.x0 - prev.bbox.x1 <= 2 * lineHeight;
    prev = w;
    if (!info) {
      close();
      continue;
    }
    const c: HeaderCell | null = cur;
    const hasDate = (x: HeaderCell) => x.day !== null || x.numeric !== null;
    if (info.yearOnly) {
      if (c && near && c.year === null && (c.month !== null || c.numeric)) {
        c.year = info.year!;
        c.words.push(w);
      }
      continue;
    }
    if (info.monthOnly) {
      if (c && near && c.day !== null && c.month === null) {
        c.month = info.month!;
        c.words.push(w);
      } else {
        close();
        cur = { ...fresh(w), month: info.month! };
      }
      continue;
    }
    const attach = c !== null && near && !hasDate(c) && (info.weekday === undefined || c.weekday === null) && (c.weekday !== null || c.month !== null);
    const target: HeaderCell = attach ? c! : fresh(w);
    if (attach) target.words.push(w);
    else close();
    if (info.weekday !== undefined) target.weekday = info.weekday;
    if (info.day !== undefined) target.day = info.day;
    if (info.month !== undefined) target.month = info.month;
    if (info.year !== undefined) target.year = info.year;
    if (info.numeric) target.numeric = info.numeric;
    cur = target;
  }
  close();
  // A month name followed by nothing (e.g. a title word) is not a column.
  return cells.filter((c) => c.day !== null || c.numeric !== null || c.weekday !== null);
}

const dayStep = (a: number, b: number): boolean => (b > a && b - a <= 7) || (a >= 25 && b <= 7);

function plausibleFraction(cells: HeaderCell[]): number {
  if (cells.length < 2) return 0;
  let good = 0;
  for (let i = 1; i < cells.length; i++) {
    const p = cells[i - 1]!;
    const c = cells[i]!;
    const pd = [p.day, p.numeric?.a, p.numeric?.b].filter((x): x is number => x != null);
    const cd = [c.day, c.numeric?.a, c.numeric?.b].filter((x): x is number => x != null);
    if (pd.some((a) => cd.some((b) => dayStep(a, b)))) good++;
  }
  return good / (cells.length - 1);
}

function weekdayFraction(cells: HeaderCell[]): number {
  if (cells.length < 2) return 0;
  let good = 0;
  for (let i = 1; i < cells.length; i++) {
    const a = cells[i - 1]!.weekday;
    const b = cells[i]!.weekday;
    if (a !== null && b !== null && (b - a + 7) % 7 === 1) good++;
  }
  return good / (cells.length - 1);
}

export type HeaderLineKind = 'dates' | 'weekdays' | null;

/**
 * Is this line a date header? Requires at least 3 cells in a plausible day sequence
 * (or weekday order), and date words must make up most of the line: a row such as
 * "SAM R.  SP 06-07 / 08-09" contains date-like tokens but is not a header.
 */
export function headerLineKind(cells: HeaderCell[], wordCount?: number): HeaderLineKind {
  const inCells = cells.reduce((n, c) => n + c.words.length, 0);
  if (wordCount !== undefined && inCells < 0.6 * wordCount) return null;
  const dated = cells.filter((c) => c.day !== null || c.numeric !== null);
  if (dated.length >= 3 && plausibleFraction(dated) >= 0.6) return 'dates';
  const weekdays = cells.filter((c) => c.weekday !== null && c.day === null && c.numeric === null);
  if (weekdays.length >= 3 && weekdays.length === cells.length && weekdayFraction(weekdays) >= 0.6) return 'weekdays';
  return null;
}

/** Month/year context found in a title or "week commencing" line. */
export interface DateContext {
  anchor?: { d: number; m: number; y?: number };
  month?: number;
  year?: number;
}

/** Extracts the first date context from a line of text (never from other staff rows' cells). */
export function parseContext(text: string, preferMDY: boolean): DateContext | null {
  const t = cleanText(text);
  let m: RegExpExecArray | null;
  const ctx: DateContext = {};
  const monthRe = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
  const candidates: { index: number; ctx: DateContext }[] = [];
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
  while ((m = iso.exec(t))) candidates.push({ index: m.index, ctx: { anchor: { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } } });
  const num = /\b(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4}|\d{2})\b/g;
  while ((m = num.exec(t))) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const y = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const dmy = a > 12 || (b <= 12 && !preferMDY);
    candidates.push({ index: m.index, ctx: { anchor: dmy ? { d: a, m: b, y } : { d: b, m: a, y } } });
  }
  // "w/c 07/12": a day/month without a year only counts after a week-commencing marker.
  const wc = /\b(?:w\s*\/\s*[cb]|wc|wb|week\s+(?:commencing|beginning|starting)|from)\s*:?\s*(?:mon(?:day)?\s+)?(\d{1,2})[/.\-](\d{1,2})\b(?![/.\-]\d)/gi;
  while ((m = wc.exec(t))) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const dmy = a > 12 || (b <= 12 && !preferMDY);
    candidates.push({ index: m.index, ctx: { anchor: dmy ? { d: a, m: b } : { d: b, m: a } } });
  }
  const dMonth = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s\\-]+${monthRe}\\.?(?:,?[\\s\\-]+(\\d{4}))?\\b`, 'gi');
  while ((m = dMonth.exec(t))) {
    const anchor: DateContext['anchor'] = { d: Number(m[1]), m: monthWord(m[2]!)! };
    if (m[3]) anchor.y = Number(m[3]);
    candidates.push({ index: m.index, ctx: { anchor } });
  }
  const monthD = new RegExp(`\\b${monthRe}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`, 'gi');
  while ((m = monthD.exec(t))) {
    if (Number(m[2]) > 31) continue;
    const anchor: DateContext['anchor'] = { d: Number(m[2]), m: monthWord(m[1]!)! };
    if (m[3]) anchor.y = Number(m[3]);
    candidates.push({ index: m.index, ctx: { anchor } });
  }
  const monthY = new RegExp(`\\b${monthRe}\\.?,?\\s+(\\d{4})\\b`, 'gi');
  while ((m = monthY.exec(t))) candidates.push({ index: m.index, ctx: { month: monthWord(m[1]!)!, year: Number(m[2]) } });
  if (!candidates.length) {
    const monthOnly = new RegExp(`\\b${monthRe}\\b`, 'i').exec(t);
    if (monthOnly) ctx.month = monthWord(monthOnly[1]!)!;
    const yearOnly = /\b(20\d{2})\b/.exec(t);
    if (yearOnly) ctx.year = Number(yearOnly[1]);
    return ctx.month !== undefined || ctx.year !== undefined ? ctx : null;
  }
  candidates.sort((a, b) => a.index - b.index);
  const first = candidates[0]!.ctx;
  if (first.anchor && first.anchor.y === undefined) {
    const yearOnly = /\b(20\d{2})\b/.exec(t);
    if (yearOnly) first.anchor.y = Number(yearOnly[1]);
  }
  if (first.anchor && !isValidYmd({ y: first.anchor.y ?? 2000, m: first.anchor.m, d: first.anchor.d })) return null;
  return first;
}

export interface ResolvedColumnDate {
  date: LocalDate | null;
  /** 0..1, before OCR confidence is applied. */
  confidence: number;
  note?: string;
  /**
   * v0.3 FieldEvidence.source for a resolved date: 'printed' when the day and month are printed in
   * the header (or its title) and nothing was assumed; 'inferred' when a year, month or order was
   * assumed, or the date was worked out from a week-commencing line and weekdays.
   */
  source?: 'printed' | 'inferred';
}

export interface ResolvedHeader {
  columns: ResolvedColumnDate[];
  warnings: RotaWarning[];
}

const ymdToDate = (y: number, m: number, d: number): LocalDate | null => (isValidYmd({ y, m, d }) ? toLocalDate({ y, m, d }) : null);

function monthShift(y: number, m: number, delta: number): { y: number; m: number } {
  const idx = y * 12 + (m - 1) + delta;
  return { y: Math.floor(idx / 12), m: (idx % 12) + 1 };
}

/** Next date after `from` (1..maxDays days) whose day-of-month is `day` (and month, when printed). */
function stepTo(from: LocalDate, day: number, month: number | null, direction: 1 | -1, maxDays = 14): LocalDate | null {
  for (let k = 1; k <= maxDays; k++) {
    const cand = addDays(from, k * direction);
    const p = parseLocalDate(cand);
    if (p.d === day && (month === null || p.m === month)) return cand;
  }
  return null;
}

interface NormCell {
  weekday: WeekdayIndex | null;
  day: number | null;
  month: number | null;
  year: number | null;
  /** Horizontal position in column pitches from the first cell (geometry limits how far dates may jump). */
  pos?: number;
}

/**
 * Most days two header cells may be apart: one day per column pitch, plus two for a
 * skipped weekend (Mon-Fri grids). Without geometry, two weeks as before.
 */
const maxDaysBetween = (a: NormCell, b: NormCell) => (a.pos === undefined || b.pos === undefined ? 14 : Math.min(14, Math.max(1, Math.round(Math.abs(b.pos - a.pos))) + 2));

const monthLabel = (date: LocalDate) => {
  const p = parseLocalDate(date);
  return `${MONTH_NAMES[p.m - 1]} ${p.y}`;
};

/**
 * Resolves printed header cells to local dates.
 * @param today the import date in the template zone (used only as a last resort).
 */
export function resolveHeaderDates(cells: HeaderCell[], context: DateContext | null, today: LocalDate, preferMDY: boolean): ResolvedHeader {
  const warnings: RotaWarning[] = [];
  const n = cells.length;
  const out: ResolvedColumnDate[] = cells.map(() => ({ date: null, confidence: 0 }));
  const todayP = parseLocalDate(today);

  // 1. Numeric dates ("03/04"): choose day/month order by sequence consistency.
  let base = 1;
  const xs = cells.map((c) => (c.words.length ? cellX(c).cx : NaN));
  const gaps = xs.slice(1).map((x, i) => x - xs[i]!).filter((d) => Number.isFinite(d) && d > 0);
  const sortedGaps = [...gaps].sort((a, b) => a - b);
  const pitch = sortedGaps.length ? sortedGaps[sortedGaps.length >> 1]! : 0;
  const posOf = (i: number) => (pitch > 0 && Number.isFinite(xs[i]!) ? (xs[i]! - xs[0]!) / pitch : undefined);
  const norm: NormCell[] = cells.map((c, i) => ({ weekday: c.weekday, day: c.day, month: c.month, year: c.year, ...(posOf(i) !== undefined ? { pos: posOf(i)! } : {}) }));
  if (cells.some((c) => c.numeric)) {
    const interpret = (mdy: boolean): NormCell[] =>
      cells.map((c, i) => {
        if (!c.numeric) return { ...norm[i]! };
        const { a, b, y } = c.numeric;
        const [d, m] = mdy ? [b, a] : [a, b];
        const ok = m >= 1 && m <= 12 && d >= 1 && d <= 31;
        const pos = norm[i]!.pos;
        return { weekday: c.weekday, day: ok ? d : null, month: ok ? m : null, year: y ?? null, ...(pos !== undefined ? { pos } : {}) };
      });
    const score = (cs: NormCell[]) => {
      let s = 0;
      for (let i = 1; i < cs.length; i++) {
        const p = cs[i - 1]!;
        const c = cs[i]!;
        if (p.day === null || c.day === null || p.month === null || c.month === null) continue;
        const y = todayP.y;
        const pd = ymdToDate(y, p.month, p.day);
        const cd = ymdToDate(c.month < p.month ? y + 1 : y, c.month, c.day);
        if (pd && cd) {
          const gap = diffDays(pd, cd);
          if (gap >= 1 && gap <= 7) s++;
        }
      }
      return s + cs.filter((c) => c.day !== null).length * 0.01;
    };
    const dmy = interpret(false);
    const mdy = interpret(true);
    const sD = score(dmy);
    const sM = score(mdy);
    const anyAmbiguous = cells.some((c) => c.numeric && c.numeric.a <= 12 && c.numeric.b <= 12 && c.numeric.a !== c.numeric.b);
    let chosen: NormCell[];
    if (Math.abs(sD - sM) < 0.5 && anyAmbiguous) {
      chosen = preferMDY ? mdy : dmy;
      base *= 0.6;
      warnings.push({
        code: 'ambiguous_date',
        message: `Dates such as 03/04 could be day/month or month/day. Read as ${preferMDY ? 'month/day' : 'day/month'}; check them.`,
      });
    } else chosen = sD >= sM ? dmy : mdy;
    chosen.forEach((c, i) => (norm[i] = c));
  }

  const dated = norm.map((c, i) => ({ c, i })).filter((x) => x.c.day !== null);
  const weekdayOnly = norm.every((c) => c.day === null && c.weekday !== null);

  // 2. Weekday-only header: needs a printed anchor ("w/c 7 Dec 2026").
  if (weekdayOnly || dated.length === 0) {
    const a = context?.anchor;
    if (a && norm[0]?.weekday != null) {
      const y = a.y ?? nearestYear(a.m, a.d, todayP);
      let date = ymdToDate(y, a.m, a.d);
      if (date) {
        const shift = (norm[0]!.weekday! - weekdayOf(date) + 7) % 7;
        date = addDays(date, shift);
        out[0] = { date, confidence: a.y !== undefined ? 0.9 * base : 0.7 * base, note: 'Date from the week-commencing line', source: 'inferred' };
        for (let i = 1; i < n; i++) {
          const wd = norm[i]!.weekday;
          const prev = out[i - 1]!.date;
          if (wd === null || prev === null) continue;
          const step = (wd - weekdayOf(prev) + 7) % 7 || 7;
          out[i] = { date: addDays(prev, step), confidence: out[0]!.confidence, note: 'Date from the week-commencing line', source: 'inferred' };
        }
        return { columns: out, warnings: withRollover(out, warnings) };
      }
    }
    warnings.push({ code: 'ambiguous_date', message: 'The rota shows weekdays but no dates. Enter the dates to continue.' });
    return { columns: out, warnings };
  }

  // 3. Find a starting point.
  const first = dated[0]!;
  let start: LocalDate | null = null;
  let conf = 0;
  let note: string | undefined;
  const fc = first.c;
  if (fc.month !== null) {
    const y = fc.year ?? context?.year ?? context?.anchor?.y ?? pickYear(fc, first.i, norm, todayP);
    start = ymdToDate(y, fc.month, fc.day!);
    conf = fc.year !== null || context?.year !== undefined || context?.anchor?.y !== undefined ? 0.97 : 0.85;
    if (fc.year === null && context?.year === undefined && context?.anchor?.y === undefined) note = 'Year not printed; taken as the nearest matching year';
  }
  if (!start && context?.anchor) {
    const a = context.anchor;
    const y = a.y ?? nearestYear(a.m, a.d, todayP);
    const anchorDate = ymdToDate(y, a.m, a.d);
    if (anchorDate) {
      for (let k = -7; k <= 7 && !start; k++) {
        const cand = addDays(anchorDate, k);
        if (parseLocalDate(cand).d === fc.day) start = addDays(cand, 0);
      }
      if (start) conf = a.y !== undefined ? 0.95 : 0.8;
    }
  }
  if (!start && context?.month !== undefined) {
    // The title month is either the month the rota starts in or the month most columns fall in
    // ("December 2026" over 28..31, 1..10, or over 28, 29, 30, 1..). Score both readings over the
    // whole sequence: impossible or out-of-sequence dates and weekday mismatches count against.
    const titleMonth = context.month;
    const y = context.year ?? nearestYear(titleMonth, fc.day!, todayP);
    const scored = [{ y, m: titleMonth }, monthShift(y, titleMonth, -1)]
      .map((o) => {
        const cand = ymdToDate(o.y, o.m, fc.day!);
        if (!cand) return null;
        const walk = walkForward(cand, first.i, norm);
        let s = 0;
        let complete = true;
        norm.forEach((c, i) => {
          if (i < first.i || c.day === null) return;
          const d = walk[i];
          if (!d) {
            s -= 10;
            complete = false;
            return;
          }
          if (c.weekday !== null && weekdayOf(d) !== c.weekday) s -= 100;
          if (parseLocalDate(d).m === titleMonth) s += 1;
        });
        return { cand, s, complete };
      })
      .filter((x): x is { cand: LocalDate; s: number; complete: boolean } => x !== null);
    const best = [...scored].sort((a, b) => b.s - a.s)[0];
    // Even when printed weekdays contradict the title, the title month is kept: step 5 below
    // leaves every contradicting column unknown rather than searching other months.
    if (best) {
      start = best.cand;
      conf = context.year !== undefined ? 0.95 : 0.8;
      const hasWeekdays = norm.some((c) => c.weekday !== null);
      const rival = scored.find((x) => x !== best && x.complete && x.s > 0);
      if (!hasWeekdays && best.complete && rival) {
        base *= 0.7;
        warnings.push({ code: 'ambiguous_date', message: `The rota header could start in ${monthLabel(best.cand)} or ${monthLabel(rival.cand)}. Assumed ${monthLabel(best.cand)}; check the dates.` });
      }
    }
  }
  if (!start && !norm.some((c) => c.weekday !== null && c.day !== null)) {
    // Bare day numbers and no month anywhere: any month would be a guess, so the dates stay unknown.
    warnings.push({ code: 'ambiguous_date', message: 'The rota does not print the month, year or weekdays. Enter the dates to continue.' });
    return { columns: out, warnings };
  }
  if (!start) {
    // Last resort: the nearest month (from 3 months back to 12 ahead) consistent with the printed weekdays.
    const found: LocalDate[] = [];
    for (let k = -3; k <= 12; k++) {
      const { y, m } = monthShift(todayP.y, todayP.m, k);
      const cand = ymdToDate(y, m, fc.day!);
      if (!cand) continue;
      if (weekdaysConsistent(cand, first.i, norm)) found.push(cand);
    }
    const upcoming = found.filter((d) => diffDays(today, d) >= -21);
    start = upcoming[0] ?? found[found.length - 1] ?? null;
    const hasWeekdays = norm.some((c) => c.weekday !== null);
    conf = hasWeekdays ? 0.7 : 0.45;
    if (start) {
      warnings.push({
        code: 'ambiguous_date',
        message: `The rota does not print the month or year. Assumed ${monthLabel(start)} (the nearest match to today); check the dates.`,
      });
      note = 'Month and year not printed; assumed';
    }
  }
  if (!start) {
    warnings.push({ code: 'ambiguous_date', message: 'Could not work out the dates in the rota header. Enter them to continue.' });
    return { columns: out, warnings };
  }

  // 4. Walk forwards and backwards from the starting column.
  const source = note || base < 1 ? 'inferred' : 'printed';
  out[first.i] = { date: start, confidence: conf * base, ...(note ? { note } : {}), source };
  let last = start;
  let lastIdx = first.i;
  for (let i = first.i + 1; i < n; i++) {
    const c = norm[i]!;
    if (c.day === null) continue;
    const next = stepTo(last, c.day, c.month, 1, maxDaysBetween(norm[lastIdx]!, c));
    if (next) {
      out[i] = { date: next, confidence: conf * base, ...(note ? { note } : {}), source };
      last = next;
      lastIdx = i;
    } else {
      out[i] = { date: null, confidence: 0, note: 'This date does not follow on from the previous column' };
    }
  }
  last = start;
  lastIdx = first.i;
  for (let i = first.i - 1; i >= 0; i--) {
    const c = norm[i]!;
    if (c.day === null) continue;
    const prev = stepTo(last, c.day, c.month, -1, maxDaysBetween(c, norm[lastIdx]!));
    if (prev) {
      out[i] = { date: prev, confidence: conf * base, source };
      last = prev;
      lastIdx = i;
    }
  }

  // 5. Printed weekdays must agree with the resolved date; otherwise the date is unknown.
  norm.forEach((c, i) => {
    const r = out[i]!;
    if (r.date && c.weekday !== null && weekdayOf(r.date) !== c.weekday) {
      out[i] = { date: null, confidence: 0, note: `Header weekday does not match ${formatHuman(r.date)}` };
      warnings.push({ code: 'ambiguous_date', message: `A header column shows a weekday that does not match its date (${formatHuman(r.date)}). Enter the correct date.` });
    }
  });
  if (out.some((r, i) => r.date === null && norm[i]!.day !== null && !r.note?.startsWith('Header weekday'))) {
    warnings.push({ code: 'ambiguous_date', message: 'Some header dates do not follow on from the previous column. Check those dates.' });
  }
  return { columns: out, warnings: withRollover(out, warnings) };
}

function withRollover(out: ResolvedColumnDate[], warnings: RotaWarning[]): RotaWarning[] {
  const dates = out.map((o) => o.date).filter((d): d is LocalDate => d !== null);
  if (dates.length >= 2) {
    const y0 = parseLocalDate(dates[0]!).y;
    const later = dates.find((d) => parseLocalDate(d).y > y0);
    if (later) {
      warnings.push({ code: 'year_rollover', message: `The rota runs from ${monthLabel(dates[0]!)} into ${monthLabel(later)}. Check the year on the later dates.` });
    }
  }
  return warnings;
}

export function nearestYear(m: number, d: number, today: Ymd): number {
  let best = today.y;
  let bestScore = Infinity;
  for (const y of [today.y - 1, today.y, today.y + 1]) {
    const cand = ymdToDate(y, m, Math.min(d, daysInMonth(y, m)));
    if (!cand) continue;
    const gap = diffDays(toLocalDate(today), cand);
    const score = gap >= -60 ? Math.abs(gap) : Math.abs(gap) * 3;
    if (score < bestScore) {
      bestScore = score;
      best = y;
    }
  }
  return best;
}

function pickYear(c: NormCell, index: number, all: NormCell[], today: Ymd): number {
  const options = [today.y, today.y + 1, today.y - 1];
  for (const y of options.sort((a, b) => Math.abs(a - nearestYear(c.month!, c.day!, today)) - Math.abs(b - nearestYear(c.month!, c.day!, today)))) {
    const date = ymdToDate(y, c.month!, c.day!);
    if (date && weekdaysConsistent(date, index, all)) return y;
  }
  return nearestYear(c.month!, c.day!, today);
}

/** Dates reached by walking forward from `start` at column `index` (null where a cell does not follow on). */
function walkForward(start: LocalDate, index: number, cells: NormCell[]): (LocalDate | null)[] {
  const out: (LocalDate | null)[] = cells.map(() => null);
  out[index] = start;
  let last = start;
  let lastIdx = index;
  for (let i = index + 1; i < cells.length; i++) {
    const c = cells[i]!;
    if (c.day === null) continue;
    const next = stepTo(last, c.day, c.month, 1, maxDaysBetween(cells[lastIdx]!, c));
    out[i] = next;
    if (next) {
      last = next;
      lastIdx = i;
    }
  }
  return out;
}

/**
 * Walks the sequence from `start` at column `index`: false when a printed weekday
 * contradicts a reached date or fewer than 60% of the later dated cells are reached
 * (a single misread cell is skipped rather than failing the whole header).
 */
function weekdaysConsistent(start: LocalDate, index: number, cells: NormCell[]): boolean {
  if (cells[index]!.weekday !== null && weekdayOf(start) !== cells[index]!.weekday) return false;
  const walk = walkForward(start, index, cells);
  let dated = 0;
  let reached = 0;
  for (let i = index + 1; i < cells.length; i++) {
    if (cells[i]!.day === null) continue;
    dated++;
    const d = walk[i];
    if (!d) continue;
    reached++;
    if (cells[i]!.weekday !== null && weekdayOf(d) !== cells[i]!.weekday) return false;
  }
  return reached >= 0.6 * dated;
}
