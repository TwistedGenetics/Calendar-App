// RFC 5545 text layer: TEXT escaping, content-line folding at 75 octets, unfolding
// and tolerant content-line parsing. No date or zone logic here.

const encoder = new TextEncoder();

/** Escapes a TEXT value (RFC 5545 3.3.11). Control characters other than tab are dropped. */
export function escapeText(value: string): string {
  return value
    .replace(/\r\n|\r/g, '\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

/** Reverses escapeText. Unknown escapes keep the escaped character (tolerant). */
export function unescapeText(value: string): string {
  return value.replace(/\\(.)/gs, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
}

/** Parameter value: quoted when it contains ; : or , (DQUOTE is not allowed and is dropped). */
export function paramValue(value: string): string {
  const v = value.replace(/["\r\n]/g, '');
  return /[;:,]/.test(v) ? `"${v}"` : v;
}

function utf8Length(codePoint: number): number {
  return codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
}

/**
 * Folds one content line so no physical line exceeds 75 octets (UTF-8), never
 * splitting a code point (RFC 5545 3.1). Continuation lines start with a space.
 */
export function foldLine(line: string): string[] {
  if (encoder.encode(line).length <= 75) return [line];
  const out: string[] = [];
  let current = '';
  let octets = 0;
  let limit = 75;
  for (const ch of line) {
    const n = utf8Length(ch.codePointAt(0)!);
    if (octets + n > limit) {
      out.push(out.length === 0 ? current : ` ${current}`);
      current = '';
      octets = 0;
      limit = 74;
    }
    current += ch;
    octets += n;
  }
  out.push(out.length === 0 ? current : ` ${current}`);
  return out;
}

/** Joins content lines into an iCalendar stream: folded, CRLF line endings, trailing CRLF. */
export function serialise(lines: string[]): string {
  return `${lines.flatMap(foldLine).join('\r\n')}\r\n`;
}

/** A physical-line-unfolded content line with its (1-based) starting line number. */
export interface RawLine {
  text: string;
  line: number;
}

/** Unfolds CRLF, LF or CR streams; a line starting with space or tab continues the previous one. */
export function unfold(text: string): RawLine[] {
  const physical = text.replace(/^﻿/, '').split(/\r\n|\n|\r/);
  const out: RawLine[] = [];
  physical.forEach((p, i) => {
    if ((p.startsWith(' ') || p.startsWith('\t')) && out.length > 0) out[out.length - 1]!.text += p.slice(1);
    else if (p.length > 0) out.push({ text: p, line: i + 1 });
  });
  return out;
}

export interface ContentLine {
  /** Upper-case property name without any group prefix. */
  name: string;
  /** Upper-case parameter names; values unquoted (RFC 6868 caret escapes decoded). */
  params: Record<string, string[]>;
  value: string;
  line: number;
}

const decodeParam = (v: string): string => v.replace(/\^(n|\^|')/g, (_, c: string) => (c === 'n' ? '\n' : c === '^' ? '^' : '"'));

/** Parses `name *(";" param) ":" value`, or returns null for a malformed line. */
export function parseContentLine(raw: RawLine): ContentLine | null {
  const s = raw.text;
  let i = 0;
  const readName = (): string => {
    const start = i;
    while (i < s.length && s[i] !== ';' && s[i] !== ':' && s[i] !== '=') i++;
    return s.slice(start, i);
  };
  let name = readName().trim();
  if (name.length === 0 || i >= s.length || s[i] === '=') return null;
  const dot = name.lastIndexOf('.');
  if (dot >= 0) name = name.slice(dot + 1);
  const params: Record<string, string[]> = {};
  while (i < s.length && s[i] === ';') {
    i++;
    const pname = readName().trim().toUpperCase();
    if (s[i] !== '=') return null;
    i++;
    const values: string[] = [];
    for (;;) {
      let v = '';
      if (s[i] === '"') {
        const close = s.indexOf('"', i + 1);
        if (close < 0) return null;
        v = s.slice(i + 1, close);
        i = close + 1;
      } else {
        const start = i;
        while (i < s.length && s[i] !== ',' && s[i] !== ';' && s[i] !== ':') i++;
        v = s.slice(start, i);
      }
      values.push(decodeParam(v));
      if (s[i] === ',') {
        i++;
        continue;
      }
      break;
    }
    if (pname.length > 0) params[pname] = [...(params[pname] ?? []), ...values];
  }
  if (s[i] !== ':') return null;
  return { name: name.toUpperCase(), params, value: s.slice(i + 1), line: raw.line };
}
