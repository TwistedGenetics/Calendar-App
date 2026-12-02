// SYNTHETIC SAMPLE ROTAS ONLY. "Try the sample rota" feeds one of these OCR documents
// (words with bounding boxes and per-word confidences, exactly what an on-device OCR
// engine returns) through the REAL @synclife/rota-import pipeline: extract -> compare
// -> approve -> undo. Nothing here is a real rota, person or workplace.
//
// The planted review cases are expressed as OCR evidence, not as answers:
//   * Jamie (first member): the mockup's "Work Rota - w/c 7 Dec": printed times; Friday's
//     times were read at 67% confidence.
//   * Sam (second member): a two-week ward grid from Mon 28 Dec: a smudged code (70%),
//     a handwritten change whose end time is illegible, an unreadable cell, annual leave,
//     plus a change, a duplicate and a shift missing from the new rota against the demo calendar.
// The extractor reads grid layouts (dates across, people down), so Jamie's personal
// sheet is supplied as a one-row grid of the same entries; the thumbnail keeps the
// mockup's photographed layout (proposal ui-006 asks for day-per-row personal sheets).
import type { LocalDate, OcrDocument, OcrWord } from '@synclife/contracts';
import { addLocalDays, mondayOf, localDateOf } from '../domain/zoned';
import { DEMO_ZONE } from './demo';

export type SampleLayout = 'week-table' | 'ward-grid';

export interface SampleCell {
  /** Text lines in the cell, as printed or handwritten (first line is the code). */
  lines: string[];
  /** OCR confidence per line (default 0.96). */
  confidence?: number[];
  /** What the schematic thumbnail shows for this cell (null = an unreadable smudge). */
  drawn: string | null;
}

export interface SampleRota {
  layout: SampleLayout;
  /** Heading drawn on the thumbnail. */
  title: string;
  /** Label of the user's row on the document. */
  personLabel: string;
  /** Where that row is, for the review screen ("(whole sheet)", "(row 4 of 9)"). */
  rowNote: string;
  dates: LocalDate[];
  cells: SampleCell[];
  document: OcrDocument;
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const OTHER_STAFF = ['ALEX P.', 'PRIYA K.', 'JORDAN T.', 'CASEY M.', 'RILEY B.', 'MORGAN L.', 'TAYLOR W.', 'DREW H.'];
const FILLER = ['D', 'L', 'N', 'OFF', 'D', 'OFF', 'L', 'N'];

const day = (d: LocalDate) => Number(d.slice(8, 10));
const month = (d: LocalDate) => Number(d.slice(5, 7)) - 1;
const year = (d: LocalDate) => Number(d.slice(0, 4));

interface Geometry {
  fontSize: number;
  labelWidth: number;
  colWidth: number;
  rowHeight: number;
  margin: number;
}

/** Lays words out like a printed table (same geometry rules as Stream D's synthetic fixtures). */
class Sheet {
  readonly words: OcrWord[] = [];
  y: number;
  constructor(readonly g: Geometry) {
    this.y = g.margin;
  }
  get charW() {
    return this.g.fontSize * 0.6;
  }
  place(text: string, x0: number, yTop: number, confidence = 0.96, centreIn?: number) {
    const parts = text.split(/\s+/).filter(Boolean);
    const total = parts.reduce((s, p) => s + p.length * this.charW, 0) + Math.max(0, parts.length - 1) * this.charW;
    let x = centreIn !== undefined ? x0 + (centreIn - total) / 2 : x0;
    const y0 = yTop + (this.g.rowHeight - this.g.fontSize) / 2;
    for (const p of parts) {
      const w = p.length * this.charW;
      this.words.push({ text: p, confidence, bbox: { x0: Math.round(x), y0: Math.round(y0), x1: Math.round(x + w), y1: Math.round(y0 + this.g.fontSize) } });
      x += w + this.charW;
    }
  }
  colX(i: number) {
    return this.g.margin + this.g.labelWidth + i * this.g.colWidth;
  }
  line(text: string, confidence?: number) {
    this.place(text, this.g.margin, this.y, confidence);
    this.y += this.g.rowHeight;
  }
  headerRow(cells: string[], label?: string) {
    if (label) this.place(label, this.g.margin + 6, this.y);
    cells.forEach((t, i) => this.place(t, this.colX(i), this.y, 0.96, this.g.colWidth));
    this.y += this.g.rowHeight;
  }
  bodyRow(label: string, cells: SampleCell[]) {
    const gap = 0.7 * this.g.rowHeight;
    const height = Math.max(1, ...cells.map((c) => c.lines.length));
    this.place(label, this.g.margin + 6, this.y);
    cells.forEach((c, i) => c.lines.forEach((l, li) => this.place(l, this.colX(i), this.y + li * gap, c.confidence?.[li] ?? 0.96, this.g.colWidth)));
    this.y += this.g.rowHeight + (height - 1) * gap;
  }
  document(columns: number): OcrDocument {
    return { width: this.g.margin * 2 + this.g.labelWidth + columns * this.g.colWidth, height: Math.round(this.y + this.g.margin), words: this.words };
  }
}

const cell = (code: string, extra: Partial<SampleCell> = {}): SampleCell => ({ lines: [code], drawn: code, ...extra });
const timed = (code: string, times: string, timeConfidence = 0.96): SampleCell => ({ lines: [code, times], confidence: [0.96, timeConfidence], drawn: code });

/** Jamie's sample: the mockup's photographed personal rota for the week after this one. */
function personalWeek(start: LocalDate, name: string): SampleRota {
  const dates = Array.from({ length: 5 }, (_, i) => addLocalDays(start, i));
  // Friday's code is clear; only its printed times were hard to read (67%).
  const cells: SampleCell[] = [timed('D', '08:00-16:00'), timed('N', '22:00-06:00'), timed('N', '22:00-06:00'), cell('OFF'), timed('D', '08:00-16:00', 0.67)];
  const sheet = new Sheet({ fontSize: 14, labelWidth: 150, colWidth: 110, rowHeight: 30, margin: 24 });
  const title = `Work Rota – w/c ${day(start)} ${MONTHS[month(start)]} ${year(start)}`;
  sheet.line(`Work Rota - w/c ${day(start)} ${MONTHS[month(start)]} ${year(start)}`);
  sheet.y += sheet.g.rowHeight * 0.5;
  sheet.headerRow(
    dates.map((d, i) => `${WEEKDAYS[i]} ${String(day(d)).padStart(2, '0')}/${String(month(d) + 1).padStart(2, '0')}`),
    'Name',
  );
  sheet.bodyRow(name, cells);
  return { layout: 'week-table', title, personLabel: name, rowNote: '(whole sheet)', dates, cells, document: sheet.document(dates.length) };
}

/** Sam's sample: a two-week ward grid with other (synthetic) staff rows. */
function wardFortnight(start: LocalDate, name: string): SampleRota {
  const dates = Array.from({ length: 14 }, (_, i) => addLocalDays(start, i));
  const label = `${name.toUpperCase()} R.`;
  const cells: SampleCell[] = [
    cell('OFF'),
    cell('L'), // published Day -> now Late
    cell('OFF'),
    cell('OFF'),
    cell('D', { confidence: [0.7] }), // smudged: read as D at 70%
    cell('OFF'), // published Night -> missing from the new rota
    cell('N'), // published Night -> already in the calendar
    cell('D'),
    { lines: ['D*', '08:00-?'], drawn: 'D*' }, // handwritten change, end time illegible
    cell('L'),
    cell('AL'),
    cell('N'),
    cell('OFF'),
    { lines: ['N'], confidence: [0.15], drawn: null }, // unreadable cell
  ];
  const sheet = new Sheet({ fontSize: 14, labelWidth: 150, colWidth: 76, rowHeight: 30, margin: 24 });
  sheet.line(`Ward 7 Staff Rota ${MONTH_NAMES[month(start)]} ${year(start)}`);
  sheet.y += sheet.g.rowHeight * 0.5;
  sheet.headerRow(dates.map((_, i) => WEEKDAYS[i % 7]!));
  sheet.headerRow(dates.map((d) => String(day(d))), 'Name');
  const others = OTHER_STAFF.map((who, r) => ({ who, cells: dates.map((_, i) => cell(FILLER[(r * 3 + i * 5) % FILLER.length]!)) }));
  const rows = [...others.slice(0, 3), { who: label, cells }, ...others.slice(3)];
  for (const r of rows) sheet.bodyRow(r.who, r.cells);
  sheet.y += sheet.g.rowHeight * 0.5;
  sheet.line('Key: D Day 08:00-16:00, L Late 14:00-22:00, N Night 22:00-06:00, OFF rest day, AL annual leave');
  return { layout: 'ward-grid', title: 'Ward 7 staff rota', personLabel: label, rowNote: `(row ${rows.findIndex((r) => r.who === label) + 1} of ${rows.length})`, dates, cells, document: sheet.document(dates.length) };
}

/** Days after this week's Monday where each sample starts (Mon 7 Dec and Mon 28 Dec 2026 for the screenshot clock). */
export const SAMPLE_START_OFFSET = { first: 7, second: 28 } as const;

/** The synthetic sample for the household's first or second member, relative to `now`. */
export function sampleRota(now: Date, member: 'first' | 'second', name: string): SampleRota {
  const monday = mondayOf(localDateOf(now, DEMO_ZONE));
  const start = addLocalDays(monday, SAMPLE_START_OFFSET[member]);
  return member === 'first' ? personalWeek(start, name) : wardFortnight(start, name);
}
