// Interprets the text of one cell in the user's row against their template.
// Printed time ranges override template times; two ranges make a split shift;
// unknown codes, unreadable text and missing times stay null (never invented).
import type { FieldEvidence, LocalTime, RotaTemplate, ShiftCodeDef } from '@synclife/contracts';
import { minutesOf, pad2 } from './dates';
import { evidenceText, foldConfusables, looksSuspicious, normaliseKey } from './text';
import { evidenceBox, type Word } from './words';

export interface Thresholds {
  /** Below this a field is flagged as low confidence (kept, but highlighted). */
  low: number;
  /** Below this a reading is treated as unreadable (value null). */
  unreadable: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = { low: 0.6, unreadable: 0.25 };

export type ReadingKind = 'shift' | 'off' | 'leave' | 'unknown';

export interface CellReading {
  kind: ReadingKind;
  code: FieldEvidence<string>;
  start: FieldEvidence<LocalTime>;
  end: FieldEvidence<LocalTime>;
  breakMinutes: FieldEvidence<number>;
  endsNextDay: boolean;
  suspicious: boolean;
  /** Short, plain unknown code (safe to quote in a warning), if any. */
  unknownCode: string | null;
}

const round = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * 1000) / 1000;

export type ValueSource = NonNullable<FieldEvidence<unknown>['source']>;

/** A field reading. `source` (v0.3) says where a non-null value came from; null values have none. */
export function evidence<T>(value: T | null, confidence: number, words?: Word[], note?: string, source?: ValueSource): FieldEvidence<T> {
  const f: FieldEvidence<T> = { value, confidence: value === null && !words?.length ? 0 : round(confidence) };
  if (words && words.length) f.evidence = { bbox: evidenceBox(words), text: evidenceText(words.map((w) => w.text).join(' ')) };
  if (note) f.note = note.slice(0, 300);
  if (value !== null && source) f.source = source;
  return f;
}

const compact = (s: string) => normaliseKey(s).replace(/ /g, '');

interface Piece {
  text: string;
  start: number;
  end: number;
  words: Word[];
}

/** Joined cell text with a map from character offsets back to source words. */
class CellText {
  readonly text: string;
  private readonly spans: { start: number; end: number; word: Word; fixed: boolean }[] = [];
  private readonly consumed: boolean[];

  constructor(words: Word[]) {
    let text = '';
    for (const w of words) {
      if (text) text += ' ';
      const fixedText = fixDigits(w.text);
      this.spans.push({ start: text.length, end: text.length + fixedText.length, word: w, fixed: fixedText !== w.text });
      text += fixedText;
    }
    this.text = text;
    this.consumed = Array.from({ length: text.length }, () => false);
  }

  wordsIn(start: number, end: number): Word[] {
    return this.spans.filter((s) => s.start < end && s.end > start).map((s) => s.word);
  }

  fixedIn(start: number, end: number): boolean {
    return this.spans.some((s) => s.start < end && s.end > start && s.fixed);
  }

  consume(start: number, end: number) {
    for (let i = start; i < end; i++) this.consumed[i] = true;
  }

  remaining(): string {
    return Array.from(this.text, (ch, i) => (this.consumed[i] ? ' ' : ch)).join('');
  }

  piece(start: number, end: number): Piece {
    return { text: this.text.slice(start, end), start, end, words: this.wordsIn(start, end) };
  }
}

/** OCR fixes inside time-like words only: O -> 0, l/I/| -> 1. */
function fixDigits(text: string): string {
  if (!/\d/.test(text) || !/^[0-9OoIl|:.\-–—hH()?apmAPM]+$/.test(text)) return text;
  return text.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1');
}

interface ParsedTime {
  minutes: number | null;
  /** Hour only, no am/pm, 1..12: could be 12-hour. */
  bareSmall: boolean;
  hadMinutes: boolean;
  is24: boolean;
}

function parseTime(h: string, m: string | undefined, ap: string | undefined): ParsedTime {
  let hour = Number(h);
  const minute = m === undefined ? 0 : Number(m);
  const meridiem = ap?.toLowerCase().replace(/\./g, '');
  if (minute > 59) return { minutes: null, bareSmall: false, hadMinutes: !!m, is24: false };
  if (meridiem) {
    if (hour < 1 || hour > 12) return { minutes: null, bareSmall: false, hadMinutes: !!m, is24: false };
    if (meridiem === 'am' && hour === 12) hour = 0;
    if (meridiem === 'pm' && hour !== 12) hour += 12;
  }
  if (hour === 24 && minute === 0) return { minutes: 0, bareSmall: false, hadMinutes: !!m, is24: true };
  if (hour > 23) return { minutes: null, bareSmall: false, hadMinutes: !!m, is24: false };
  return { minutes: hour * 60 + minute, bareSmall: !meridiem && hour >= 1 && hour <= 12, hadMinutes: !!m, is24: false };
}

const fmt = (minutes: number): LocalTime => `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;

interface TimeRange {
  start: number | null;
  end: number | null;
  piece: Piece;
  fixed: boolean;
  ambiguous12h: boolean;
}

const T = String.raw`(\d{1,2})(?:[:.h]?(\d{2}))?\s*([ap]\.?m\.?)?`;
const SEP = String.raw`\s*(?:-|–|—|to|until|till)\s*`;
const RANGE_RE = new RegExp(String.raw`(?<![\d:.])${T}${SEP}${T}(?![\d:])`, 'gi');
const START_ONLY_RE = new RegExp(String.raw`(?<![\d:.])${T}\s*(?:-|–|—)\s*(?:\?+|(?=\s|$))`, 'gi');
const END_ONLY_RE = new RegExp(String.raw`(?:^|\s)(?:\?+\s*)?(?:-|–|—)\s*${T}(?![\d:])`, 'gi');

function findRanges(cell: CellText): TimeRange[] {
  const ranges: TimeRange[] = [];
  const take = (re: RegExp, build: (m: RegExpExecArray) => { start: ParsedTime | null; end: ParsedTime | null }) => {
    const text = cell.remaining();
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const { start, end } = build(m);
      const s = start?.minutes ?? null;
      const e = end?.minutes ?? null;
      if ((start && start.minutes === null) || (end && end.minutes === null)) continue;
      const from = m.index + (m[0].length - m[0].trimStart().length);
      const to = m.index + m[0].length;
      let ambiguous12h = false;
      if (s !== null && e !== null && start && end && start.bareSmall && end.bareSmall) {
        const dur = (e - s + 1440) % 1440;
        if (dur > 16 * 60) ambiguous12h = true;
      }
      ranges.push({ start: s, end: e, piece: cell.piece(from, to), fixed: cell.fixedIn(from, to), ambiguous12h });
      cell.consume(from, to);
    }
  };
  take(RANGE_RE, (m) => ({ start: parseTime(m[1]!, m[2], m[3]), end: parseTime(m[4]!, m[5], m[6]) }));
  take(START_ONLY_RE, (m) => ({ start: parseTime(m[1]!, m[2], m[3]), end: null }));
  take(END_ONLY_RE, (m) => ({ start: null, end: parseTime(m[1]!, m[2], m[3]) }));
  return ranges.sort((a, b) => a.piece.start - b.piece.start);
}

const BREAK_RES = [
  /\(\s*(\d{1,3})\s*(?:m|mins?|minutes)?\s*\)/gi,
  /\b(?:brk|break|bk)\.?\s*:?\s*(\d{1,3})\s*(?:m|mins?|minutes)?\b/gi,
  /\b(\d{1,3})\s*(?:m|mins?|minutes)\b/gi,
];

function findBreak(cell: CellText): { minutes: number; piece: Piece } | null {
  for (const re of BREAK_RES) {
    re.lastIndex = 0;
    const m = re.exec(cell.remaining());
    if (m) {
      const minutes = Number(m[1]);
      cell.consume(m.index, m.index + m[0].length);
      if (minutes <= 480) return { minutes, piece: cell.piece(m.index, m.index + m[0].length) };
    }
  }
  return null;
}

interface CodeHit {
  def: ShiftCodeDef;
  piece: Piece;
  confidence: number;
  note?: string;
}

function matchCodes(cell: CellText, template: RotaTemplate): { hits: CodeHit[]; unknown: Piece[]; marks: boolean } {
  const hits: CodeHit[] = [];
  // Every printed form of each code: the code itself, then its aliases (v0.3). A hit always
  // records the canonical def, so events keep the template's code.
  const forms = template.codes.flatMap((def) => [{ def, text: def.code.trim(), alias: false }, ...(def.aliases ?? []).map((a) => ({ def, text: a.trim(), alias: true }))]).filter((f) => f.text);
  const aliasNote = (f: { def: ShiftCodeDef; alias: boolean }, printed: string) => (f.alias ? `Printed as "${evidenceText(printed, 20)}", your alias for ${f.def.code}.` : undefined);
  // Forms that contain separators ("A/L") are matched before the text is split.
  const separated = forms.filter((f) => /[^A-Za-z0-9]/.test(f.text)).sort((a, b) => b.text.length - a.text.length);
  for (const form of separated) {
    const pattern = Array.from(form.text, (ch) => (/[A-Za-z0-9]/.test(ch) ? ch : `\\s*${ch.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')}\\s*`)).join('');
    const re = new RegExp(`(?:^|(?<=[\\s,;+&]))${pattern}(?=$|[\\s,;+&])`, 'gi');
    let m: RegExpExecArray | null;
    const text = cell.remaining();
    while ((m = re.exec(text))) {
      const note = aliasNote(form, m[0]);
      hits.push({ def: form.def, piece: cell.piece(m.index, m.index + m[0].length), confidence: 1, ...(note ? { note } : {}) });
      cell.consume(m.index, m.index + m[0].length);
    }
  }
  const byKey = new Map<string, (typeof forms)[number]>();
  const byFolded = new Map<string, ShiftCodeDef[]>();
  const byLabel = new Map<string, ShiftCodeDef[]>();
  for (const form of forms) {
    const k = compact(form.text);
    if (!k) continue;
    if (!byKey.has(k)) byKey.set(k, form);
    const f = foldConfusables(k);
    const list = byFolded.get(f) ?? [];
    if (!list.includes(form.def)) byFolded.set(f, [...list, form.def]);
  }
  for (const def of template.codes) {
    const l = compact(def.label);
    if (l.length >= 3) byLabel.set(l, [...(byLabel.get(l) ?? []), def]);
  }
  const unknown: Piece[] = [];
  let marks = false;
  const text = cell.remaining();
  const tokenRe = /[^\s/,;+&|]+/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(text))) {
    const raw = m[0];
    const core = raw.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
    if (core !== raw) marks = marks || /[*!#^~]/.test(raw);
    if (!core) continue;
    const offset = m.index + raw.indexOf(core);
    const piece = cell.piece(offset, offset + core.length);
    const key = compact(core);
    const exact = byKey.get(key);
    if (exact) {
      const note = aliasNote(exact, core);
      hits.push({ def: exact.def, piece, confidence: 1, ...(note ? { note } : {}) });
      continue;
    }
    const folded = byFolded.get(foldConfusables(key));
    if (folded && folded.length === 1) {
      hits.push({ def: folded[0]!, piece, confidence: 0.85, note: `Read as "${evidenceText(core, 20)}"; matched to ${folded[0]!.code}` });
      continue;
    }
    const label = byLabel.get(key);
    if (label && label.length === 1) {
      hits.push({ def: label[0]!, piece, confidence: 0.9 });
      continue;
    }
    unknown.push(piece);
  }
  hits.sort((a, b) => a.piece.start - b.piece.start);
  return { hits, unknown, marks };
}

const minConf = (words: Word[]) => (words.length ? Math.min(...words.map((w) => w.conf)) : 0);

/**
 * Reads one cell. Returns one reading per shift (two for a split shift) or an
 * empty list for a blank cell.
 */
export function interpretCell(words: Word[], template: RotaTemplate, thresholds: Thresholds = DEFAULT_THRESHOLDS): CellReading[] {
  if (!words.length) return [];
  const raw = words.map((w) => w.text).join(' ');
  const nullTime = evidence<LocalTime>(null, 0);
  const nullBreak = evidence<number>(null, 0);

  if (looksSuspicious(raw)) {
    return [
      {
        kind: 'unknown',
        code: evidence<string>(null, minConf(words), words, 'Not a shift code. This text was treated as data only and ignored.'),
        start: nullTime,
        end: nullTime,
        breakMinutes: nullBreak,
        endsNextDay: false,
        suspicious: true,
        unknownCode: null,
      },
    ];
  }

  const cell = new CellText(words);
  const ranges = findRanges(cell);
  const brk = findBreak(cell);
  const matched = matchCodes(cell, template);
  const { hits, marks } = matched;
  // Digits with time punctuation that did not parse as a time ("25:00-26:00", "07:6O"): printed
  // times exist but are unreadable, so the template must not silently fill them in.
  const isTimeLike = (p: Piece) => /\d/.test(p.text) && /[:.\-–—]/.test(p.text);
  const garbledTimes = matched.unknown.filter(isTimeLike);
  const unknown = matched.unknown.filter((p) => !isTimeLike(p));
  const unknownText = unknown.map((p) => p.text).join(' ');
  const safeUnknown = unknown.length && /^[A-Za-z0-9]{1,8}$/.test(unknownText.replace(/\s/g, '')) ? evidenceText(unknownText, 12) : null;
  const extraNotes: string[] = [];
  if (marks) extraNotes.push('The cell has an extra mark; check the source.');
  if (hits.length && unknown.length) extraNotes.push('Some text in the cell was not recognised.');

  const timeField = (minutes: number | null, range: TimeRange, side: 'start' | 'end'): FieldEvidence<LocalTime> => {
    const conf = minConf(range.piece.words) * (range.fixed ? 0.9 : 1);
    if (range.ambiguous12h) return evidence<LocalTime>(null, conf, range.piece.words, 'Times could be 12- or 24-hour. Enter the times.');
    if (minutes === null) return evidence<LocalTime>(null, conf, range.piece.words, `${side === 'start' ? 'Start' : 'End'} time missing or unreadable on the rota.`);
    if (conf < thresholds.unreadable) return evidence<LocalTime>(null, conf, range.piece.words, 'Too unclear to read. Enter the time.');
    const notes = ['Printed on the rota.'];
    if (conf < thresholds.low) notes.push('Low recognition confidence; check against the source.');
    return evidence(fmt(minutes), conf, range.piece.words, notes.join(' '), 'printed');
  };

  const breakField = (def: ShiftCodeDef | null): FieldEvidence<number> => {
    if (brk) return evidence(brk.minutes, minConf(brk.piece.words), brk.piece.words, 'Printed on the rota.', 'printed');
    if (def?.breakMinutes !== undefined) return evidence(def.breakMinutes, 1, undefined, 'From your template.', 'template');
    return evidence<number>(null, 0, undefined, 'No break on the rota or in your template.');
  };

  const build = (kind: ReadingKind, hit: CodeHit | null, range: TimeRange | null, codeOverride?: FieldEvidence<string>): CellReading => {
    const codeConf = hit ? minConf(hit.piece.words) * hit.confidence : 0;
    let code: FieldEvidence<string>;
    if (codeOverride) code = codeOverride;
    else if (hit && codeConf < thresholds.unreadable) code = evidence<string>(null, codeConf, hit.piece.words, 'Too unclear to read. Choose the code from the source.');
    else if (hit) {
      const notes = [hit.note, codeConf < thresholds.low ? 'Low recognition confidence; check against the source.' : undefined, ...extraNotes].filter(Boolean);
      code = evidence(hit.def.code, codeConf, hit.piece.words, notes.join(' ') || undefined, 'printed');
    } else code = evidence<string>(null, 0, unknown.flatMap((p) => p.words), 'Shift code missing.');
    // An unreadable code says nothing about what kind of day it is; a times-only cell is a shift.
    const effectiveKind: ReadingKind = code.value === null && (hit !== null || kind !== 'shift') ? 'unknown' : kind;
    let start = nullTime;
    let end = nullTime;
    let breakMinutes = nullBreak;
    if (effectiveKind === 'shift' || (effectiveKind === 'unknown' && range)) {
      if (range) {
        start = timeField(range.start, range, 'start');
        end = timeField(range.end, range, 'end');
        if (hit && (hit.def.start !== start.value || hit.def.end !== end.value) && start.value && end.value && (hit.def.start || hit.def.end)) {
          const t = `Printed times override your template (${hit.def.start ?? '?'}–${hit.def.end ?? '?'}).`;
          start = { ...start, note: t };
          end = { ...end, note: t };
        }
      } else if (hit && hit.def.kind === 'shift' && garbledTimes.length) {
        const ws = garbledTimes.flatMap((p) => p.words);
        start = evidence<LocalTime>(null, minConf(ws), ws, 'Printed times could not be read. Enter the times.');
        end = start;
      } else if (hit && hit.def.kind === 'shift') {
        const tconf = code.value === null ? 0 : code.confidence;
        start = hit.def.start ? evidence(hit.def.start, tconf, undefined, `From your template for ${hit.def.code}.`, 'template') : evidence<LocalTime>(null, 0, undefined, `No start time on the rota or in your template for ${hit.def.code}.`);
        end = hit.def.end ? evidence(hit.def.end, tconf, undefined, `From your template for ${hit.def.code}.`, 'template') : evidence<LocalTime>(null, 0, undefined, `No end time on the rota or in your template for ${hit.def.code}.`);
        if (code.value === null) {
          start = nullTime;
          end = nullTime;
        }
      }
      if (effectiveKind === 'shift') breakMinutes = breakField(hit?.def ?? null);
    }
    let endsNextDay = false;
    if (start.value && end.value) {
      const s = minutesOf(start.value);
      const e = minutesOf(end.value);
      endsNextDay = e <= s;
      if (e === s) {
        const note = 'Start and end are the same time (24-hour shift?). Check the source.';
        start = { ...start, confidence: Math.min(start.confidence, 0.5), note };
        end = { ...end, confidence: Math.min(end.confidence, 0.5), note };
      }
    }
    return { kind: effectiveKind, code, start, end, breakMinutes, endsNextDay, suspicious: false, unknownCode: safeUnknown };
  };

  // A code next to text that is neither a code, a time nor a break is not trusted: in photos this
  // is how fragments of neighbouring rows or the table border end up in a cell. The reading is
  // offered in the note; the user confirms it.
  if (hits.length && unknown.length) {
    const read = hits.map((h) => h.def.code).join(' ');
    const ws = [...hits.flatMap((h) => h.piece.words), ...unknown.flatMap((p) => p.words)];
    const codeEv = evidence<string>(null, minConf(ws), ws, `Read as ${read}, but the cell also has text that was not recognised. Choose the code.`);
    if (!ranges.length) return [build('unknown', null, null, codeEv)];
    return ranges.map((r) => build('unknown', null, r, codeEv));
  }

  // Unknown text and no recognised code: unknown code (printed times are still shown as evidence).
  if (!hits.length && unknown.length) {
    const codeEv = evidence<string>(null, minConf(unknown.flatMap((p) => p.words)), unknown.flatMap((p) => p.words), safeUnknown ? `"${safeUnknown}" is not in your template.` : 'Unrecognised text; not in your template.');
    if (!ranges.length) return [build('unknown', null, null, codeEv)];
    return ranges.map((r) => build('unknown', null, r, codeEv));
  }

  // Times only: infer the code only when exactly one template shift has exactly these times.
  if (!hits.length) {
    if (!ranges.length && garbledTimes.length) {
      const ws = garbledTimes.flatMap((p) => p.words);
      const reading = build('shift', null, null, evidence<string>(null, 0, ws, 'No shift code printed. Choose the code.'));
      reading.start = evidence<LocalTime>(null, minConf(ws), ws, 'Printed times could not be read. Enter the times.');
      reading.end = reading.start;
      return [reading];
    }
    if (!ranges.length) {
      // Only a break or marks: nothing interpretable.
      return [build('unknown', null, null, evidence<string>(null, minConf(words), words, 'Unrecognised text; not in your template.'))];
    }
    return ranges.map((r) => {
      const matches = template.codes.filter((c) => c.kind === 'shift' && r.start !== null && r.end !== null && c.start === fmt(r.start) && c.end === fmt(r.end));
      if (matches.length === 1) {
        const def = matches[0]!;
        const reading = build('shift', null, r, evidence(def.code, 0.7 * minConf(r.piece.words), r.piece.words, `No code printed; times match ${def.code} in your template.`, 'inferred'));
        reading.breakMinutes = breakField(def);
        return reading;
      }
      return build('shift', null, r, evidence<string>(null, 0, r.piece.words, 'No shift code printed. Choose the code.'));
    });
  }

  if (hits.length === 1) {
    const hit = hits[0]!;
    if (hit.def.kind !== 'shift') {
      const reading = build(hit.def.kind, hit, null);
      if (ranges.length) reading.code = { ...reading.code, note: [reading.code.note, `Times printed with ${hit.def.code} were not used.`].filter(Boolean).join(' ') };
      return [reading];
    }
    if (!ranges.length) return [build('shift', hit, null)];
    return ranges.map((r) => build('shift', hit, r));
  }

  // Several codes in one cell.
  if (!ranges.length) return hits.map((h) => build(h.def.kind, h, null));
  if (ranges.length === hits.length) return hits.map((h, i) => build(h.def.kind, h, h.def.kind === 'shift' ? ranges[i]! : null));
  return hits.map((h) => {
    const r = build(h.def.kind, h, null);
    if (h.def.kind === 'shift') {
      const note = 'Could not tell which printed times belong to which code. Enter the times.';
      r.start = evidence<LocalTime>(null, 0, undefined, note);
      r.end = evidence<LocalTime>(null, 0, undefined, note);
      r.endsNextDay = false;
    }
    return r;
  });
}

/** Required fields that are still null for a reading of this kind. */
export function unresolvedFields(kind: ReadingKind, fields: { date: unknown; code: unknown; start: unknown; end: unknown }): ('date' | 'code' | 'start' | 'end')[] {
  const out: ('date' | 'code' | 'start' | 'end')[] = [];
  if (fields.date === null) out.push('date');
  if (fields.code === null || kind === 'unknown') out.push('code');
  if (kind === 'shift') {
    if (fields.start === null) out.push('start');
    if (fields.end === null) out.push('end');
  }
  return out;
}
