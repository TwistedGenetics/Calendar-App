// Legend / key detection. Rotas often print a key such as "E = 07:00-15:00",
// "Key: E Early 07:00-15:00, L Late 13:00-21:00, OFF Rest day" or "Late 14:00–22:00".
// The key is read only from lines that are not staff rows (titles, captions, footers,
// notes) or from short code-labelled rows of a key table, and only ever produces
// *suggestions* for the user's own template; nothing is applied without their
// confirmation, and text that looks like an instruction is ignored.
import { err } from '@synclife/contracts';
import type { BoundingBox, LocalTime, Result, RotaTemplate, ShiftCodeDef } from '@synclife/contracts';
import { pad2 } from './dates';
import type { Layout } from './layout';
import { validateTemplate } from './template';
import { cleanText, evidenceText, looksSuspicious, normaliseKey } from './text';
import { evidenceBox, lineText, type Line } from './words';

export interface LegendEntry {
  /** Code as printed ("E", "LD", "A/L"); null for label-only entries such as "Late 14:00-22:00". */
  code: string | null;
  label: string | null;
  kind: 'shift' | 'off' | 'leave';
  start?: LocalTime;
  end?: LocalTime;
  breakMinutes?: number;
  evidence: { bbox: BoundingBox; text: string };
  /** 0..1: lowest OCR confidence of the line. */
  confidence: number;
}

const CODE = String.raw`[A-Z][A-Z0-9]{0,3}(?:\/[A-Z0-9]{1,3})?`;
const WORD = String.raw`[A-Za-z][A-Za-z'’]+`;
const TIME = String.raw`(\d{1,2})(?:[:.h]?(\d{2}))?\s*([ap]\.?m\.?)?`;
const RANGE = String.raw`${TIME}\s*(?:-|–|—|to)\s*${TIME}`;
const BREAK = String.raw`\(?\s*(?:(?:brk|break|unpaid break)\s*:?\s*)?(\d{1,3})\s*(?:m|mins?|minutes)\s*(?:break|brk)?\s*\)?|\(\s*(\d{1,3})\s*\)`;
// One entry: optional code, optional separator, optional label words, optional range, optional break.
const ENTRY = new RegExp(
  String.raw`(?:^|(?<=[\s,;|]))(?:(${CODE})\s*(?:=|:|-|–)?\s+)?((?:${WORD})(?:\s+(?:${WORD}))*)?\s*(?:\(?${RANGE}\)?)?\s*(?:${BREAK})?(?=$|[\s,;|])`,
  'g',
);

const OFF_WORDS = /\b(off|rest(?:\s*day)?|day\s*off|rd|non[-\s]?working)\b/i;
const LEAVE_WORDS = /\b(leave|holiday|annual|study|sick|vacation|bank\s*holiday|a\/l|toil)\b/i;
const NOT_LABELS = /^(key|legend|codes?|shifts?|times?|and|or|the|to|from|with|break|mins?|minutes|hrs?|hours)$/i;

function time(h: string, m: string | undefined, ap: string | undefined): number | null {
  let hour = Number(h);
  const minute = m === undefined ? 0 : Number(m);
  if (minute > 59) return null;
  const meridiem = ap?.toLowerCase().replace(/\./g, '');
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === 'am' && hour === 12) hour = 0;
    if (meridiem === 'pm' && hour !== 12) hour += 12;
  } else if (m === undefined) return null; // "7-3": could be 12- or 24-hour; never guessed in a key
  if (hour === 24 && minute === 0) return 0;
  if (hour > 23) return null;
  return hour * 60 + minute;
}

const fmt = (minutes: number): LocalTime => `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;

/** Parses the text of one legend line into entries (pure; exported for tests). */
export function parseLegendText(text: string): (Omit<LegendEntry, 'evidence' | 'confidence'> & { source: string })[] {
  const t = cleanText(text).replace(/^\s*(key|legend|codes?|shift codes?)\s*[:\-–]\s*/i, '');
  if (!t || looksSuspicious(t)) return [];
  const out: (Omit<LegendEntry, 'evidence' | 'confidence'> & { source: string })[] = [];
  ENTRY.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ENTRY.exec(t))) {
    if (!m[0].trim()) {
      ENTRY.lastIndex++;
      continue;
    }
    let code = m[1] ?? null;
    let label = m[2]?.trim() ?? null;
    // "OFF Rest day": OFF is matched as the code; a lone upper-case word with nothing after it is a code too.
    if (!code && label && /^[A-Z][A-Z0-9/]{0,4}$/.test(label) && !m[3]) {
      code = label;
      label = null;
    }
    if (label) {
      const words = label.split(/\s+/).filter((w) => !NOT_LABELS.test(w));
      label = words.length ? words.slice(0, 4).join(' ') : null;
    }
    const hasRange = m[3] !== undefined && m[6] !== undefined;
    const start = hasRange ? time(m[3]!, m[4], m[5]) : null;
    const end = hasRange ? time(m[6]!, m[7], m[8]) : null;
    const brk = m[9] ?? m[10];
    if (!code && !label) continue;
    if (!hasRange && !(code && label)) continue; // a bare word is not a key entry
    if (hasRange && (start === null || end === null) && !(code && label)) continue;
    const kindText = `${code ?? ''} ${label ?? ''}`;
    const kind: LegendEntry['kind'] = start !== null && end !== null ? 'shift' : OFF_WORDS.test(kindText) ? 'off' : LEAVE_WORDS.test(kindText) ? 'leave' : 'shift';
    const entry: Omit<LegendEntry, 'evidence' | 'confidence'> & { source: string } = { code, label, kind, source: m[0].trim() };
    if (start !== null && end !== null) {
      entry.start = fmt(start);
      entry.end = fmt(end);
    }
    if (brk !== undefined && Number(brk) <= 480) entry.breakMinutes = Number(brk);
    out.push(entry);
    if (out.length >= 40) break;
  }
  return out;
}

const CODE_LABEL_ROW = /^[A-Z][A-Z0-9]{0,3}(\/[A-Z0-9]{1,3})?$/;

/** Running text (a footer, a caption) rather than a table row: most gaps between words are word spaces. */
function isProse(line: Line, lineHeight: number): boolean {
  if (line.words.length < 2) return true;
  let small = 0;
  for (let i = 1; i < line.words.length; i++) if (line.words[i]!.bbox.x0 - line.words[i - 1]!.bbox.x1 <= 1.5 * lineHeight) small++;
  return small >= 0.7 * (line.words.length - 1);
}

/**
 * Legend entries in a laid-out document. Candidate lines: running text that is not a
 * date header (titles, captions, footers, notes) and rows of a key table (a short code
 * as the row label). Staff rows (a name followed by spaced-out cells) and the user's
 * own row are never read.
 */
export function findLegend(layout: Layout, userLines: Set<Line>): LegendEntry[] {
  const header = new Set(layout.blocks.flatMap((b) => b.headerLines));
  const rowLabel = new Map<Line, string>();
  for (const b of layout.blocks) for (const r of b.rows) for (const l of r.lines) rowLabel.set(l, r.label);
  const entries: LegendEntry[] = [];
  // Labels of staff rows: a line that contains one is never read, even if it looks like running text.
  const staffRows = layout.blocks.flatMap((b) => b.rows).filter((r) => r.lines[0] && !isProse(r.lines[0], layout.lineHeight));
  const names = [...new Set(staffRows.map((r) => normaliseKey(r.label)))].filter((n) => n.length >= 3 && !CODE_LABEL_ROW.test(n));
  for (const line of layout.lines) {
    if (header.has(line) || userLines.has(line)) continue;
    const label = rowLabel.get(line);
    if (label !== undefined && !isProse(line, layout.lineHeight) && !CODE_LABEL_ROW.test(label.trim())) continue; // a staff row: never read
    const text = lineText(line);
    const key = ` ${normaliseKey(text)} `;
    if (names.some((n) => key.includes(` ${n} `))) continue;
    for (const e of parseLegendText(text)) {
      if (entries.length >= 60) break;
      // Evidence is the entry itself, never the rest of the line.
      const tokens = new Set(e.source.split(/\s+/));
      const words = line.words.filter((w) => tokens.has(w.text));
      const { source, ...entry } = e;
      entries.push({ ...entry, evidence: { bbox: evidenceBox(words.length ? words : line.words), text: evidenceText(source) }, confidence: Math.round(Math.min(...(words.length ? words : line.words).map((w) => w.conf)) * 1000) / 1000 });
    }
  }
  return entries;
}

export type TemplateSuggestion =
  | { type: 'add-code'; def: ShiftCodeDef; reason: string; evidence?: { bbox?: BoundingBox; text?: string } }
  | { type: 'update-code'; code: string; changes: Partial<Pick<ShiftCodeDef, 'start' | 'end' | 'breakMinutes' | 'label'>>; reason: string; evidence?: { bbox?: BoundingBox; text?: string } }
  | { type: 'add-alias'; alias: string; reason: string; evidence?: { bbox?: BoundingBox; text?: string } }
  /** v0.3: another way the rota prints one of the user's codes (ShiftCodeDef.aliases). */
  | { type: 'add-code-alias'; code: string; alias: string; reason: string; evidence?: { bbox?: BoundingBox; text?: string } };

const keyOf = (s: string) => normaliseKey(s).replace(/ /g, '');
/** The template code printed as `text`: by code, then by alias (v0.3). */
const defByPrinted = (template: RotaTemplate, text: string) =>
  template.codes.find((c) => keyOf(c.code) === keyOf(text)) ?? template.codes.find((c) => (c.aliases ?? []).some((a) => keyOf(a) === keyOf(text)));

/** Suggestions for the user's template from a rota's key. Never applied automatically. */
export function suggestFromLegend(template: RotaTemplate, legend: LegendEntry[]): TemplateSuggestion[] {
  const out: TemplateSuggestion[] = [];
  const seen = new Set<string>();
  for (const e of legend) {
    const def =
      (e.code ? defByPrinted(template, e.code) : undefined) ??
      (!e.code && e.label ? template.codes.find((c) => keyOf(c.label) === keyOf(e.label!)) : undefined);
    const evidence = { bbox: e.evidence.bbox, text: e.evidence.text };
    if (def) {
      const changes: Partial<Pick<ShiftCodeDef, 'start' | 'end' | 'breakMinutes'>> = {};
      if (def.kind === 'shift' && e.start && e.end && (def.start !== e.start || def.end !== e.end)) {
        changes.start = e.start;
        changes.end = e.end;
      }
      if (def.kind === 'shift' && e.breakMinutes !== undefined && def.breakMinutes !== e.breakMinutes) changes.breakMinutes = e.breakMinutes;
      const key = `u:${def.code}`;
      if (Object.keys(changes).length && !seen.has(key)) {
        seen.add(key);
        const what = changes.start ? `${changes.start}–${changes.end}` : `a ${changes.breakMinutes}-minute break`;
        out.push({ type: 'update-code', code: def.code, changes, reason: `The rota's key gives ${def.code} (${def.label}) as ${what}.`, evidence });
      }
      continue;
    }
    const code = (e.code ?? e.label ?? '').trim();
    if (!code || code.length > 12 || seen.has(`a:${keyOf(code)}`)) continue;
    seen.add(`a:${keyOf(code)}`);
    const label = (e.label ?? e.code ?? code).trim().slice(0, 60);
    const newDef: ShiftCodeDef = { code, label, kind: e.kind };
    if (e.kind === 'shift' && e.start && e.end) {
      newDef.start = e.start;
      newDef.end = e.end;
    }
    if (e.kind === 'shift' && e.breakMinutes !== undefined) newDef.breakMinutes = e.breakMinutes;
    out.push({ type: 'add-code', def: newDef, reason: `The rota's key lists ${code}${e.label && e.label !== code ? ` (${e.label})` : ''}, which is not in your template.`, evidence });
  }
  return out;
}

/**
 * Applies the suggestions the user accepted to their own template and validates the
 * result. The template stays private (`shared: false`); the caller stores it.
 */
export function applyTemplateSuggestions(template: RotaTemplate, accepted: TemplateSuggestion[]): Result<RotaTemplate> {
  const next: RotaTemplate = { ...template, codes: template.codes.map((c) => ({ ...c })), personAliases: [...template.personAliases], shared: false };
  for (const s of accepted) {
    if (s.type === 'add-code') {
      if (next.codes.some((c) => keyOf(c.code) === keyOf(s.def.code))) return err('invalid', `${s.def.code} is already in your template.`);
      if (looksSuspicious(`${s.def.code} ${s.def.label}`)) return err('invalid', 'That code cannot be added.');
      next.codes.push({ ...s.def, code: cleanText(s.def.code), label: cleanText(s.def.label) });
    } else if (s.type === 'update-code') {
      const def = next.codes.find((c) => keyOf(c.code) === keyOf(s.code));
      if (!def) return err('invalid', `${s.code} is not in your template.`);
      Object.assign(def, s.changes);
    } else if (s.type === 'add-code-alias') {
      const def = next.codes.find((c) => keyOf(c.code) === keyOf(s.code));
      if (!def) return err('invalid', `${s.code} is not in your template.`);
      const alias = cleanText(s.alias);
      if (!alias || looksSuspicious(alias)) return err('invalid', 'That code cannot be added.');
      const aliases = def.aliases ?? [];
      if (!aliases.some((a) => keyOf(a) === keyOf(alias))) def.aliases = [...aliases, alias];
    } else if (s.type === 'add-alias') {
      const alias = cleanText(s.alias).slice(0, 80);
      if (!alias || looksSuspicious(alias)) return err('invalid', 'That name cannot be added.');
      if (!next.personAliases.some((a) => keyOf(a) === keyOf(alias))) next.personAliases.push(alias);
    }
  }
  return validateTemplate(next);
}

