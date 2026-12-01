// Table layout analysis: finds date-header blocks (one per week or rota page),
// derives date columns from header geometry, and groups the lines below each
// header into rows (a label in the left-hand column starts a row; lines without
// a label continue the previous row, e.g. stacked times in one cell).
import type { BoundingBox, LocalDate, RotaWarning } from '@synclife/contracts';
import { addDays, diffDays, formatHuman } from './dates';
import { cellX, headerLineKind, parseContext, parseHeaderCells, resolveHeaderDates, type DateContext, type HeaderCell } from './header';
import { groupLines, lineText, median, unionBox, type Line, type Word } from './words';
import { evidenceText } from './text';

export interface Column {
  cx: number;
  date: LocalDate | null;
  /** Includes the OCR confidence of the header words. */
  confidence: number;
  evidence?: { bbox: BoundingBox; text: string };
  note?: string;
  placeholder: boolean;
}

export interface TableRow {
  label: string;
  labelWords: Word[];
  lines: Line[];
  /** Column index -> words in reading order. */
  cells: Map<number, Word[]>;
}

export interface Block {
  headerLines: Line[];
  columns: Column[];
  pitch: number;
  labelRight: number;
  rows: TableRow[];
  /** Lines in the block region that belong to no row (legends, notes). */
  otherLines: Line[];
}

export interface Layout {
  lines: Line[];
  lineHeight: number;
  blocks: Block[];
  warnings: RotaWarning[];
}

interface HeaderGroup {
  lines: Line[];
  cells: HeaderCell[];
  kind: 'dates' | 'weekdays';
}

function findHeaders(lines: Line[], lineHeight: number): HeaderGroup[] {
  const parsed = lines.map((l) => {
    const cells = parseHeaderCells(l.words, lineHeight);
    return { line: l, cells, kind: headerLineKind(cells, l.words.length) };
  });
  const used = new Set<number>();
  const groups: HeaderGroup[] = [];
  parsed.forEach((p, i) => {
    if (p.kind !== 'dates') return;
    const dated = p.cells.filter((c) => c.day !== null || c.numeric !== null);
    const cells: HeaderCell[] = dated.map((c) => ({ ...c, words: [...c.words] }));
    const groupLines = [p.line];
    used.add(i);
    const pitch = median(cells.slice(1).map((c, k) => cellX(c).cx - cellX(cells[k]!).cx)) || lineHeight * 4;
    for (const j of [i - 1, i + 1]) {
      const q = parsed[j];
      // Table rows are typically 2-3 text heights tall; allow a little more.
      if (!q || q.kind !== 'weekdays' || used.has(j) || Math.abs(q.line.cy - p.line.cy) > 4 * lineHeight) continue;
      used.add(j);
      groupLines.push(q.line);
      for (const wc of q.cells) {
        const wx = cellX(wc).cx;
        let best: HeaderCell | null = null;
        let bestDist = Infinity;
        for (const c of cells) {
          const d = Math.abs(cellX(c).cx - wx);
          if (d < bestDist) {
            best = c;
            bestDist = d;
          }
        }
        if (best && bestDist <= 0.5 * pitch) {
          if (best.weekday === null) best.weekday = wc.weekday;
          best.words.push(...wc.words);
        } else {
          // Weekday printed but its date is unreadable: keep the column so cells below it are not misassigned.
          cells.push({ ...wc, words: [...wc.words] });
        }
      }
    }
    cells.sort((a, b) => cellX(a).cx - cellX(b).cx);
    groups.push({ lines: groupLines.sort((a, b) => a.cy - b.cy), cells, kind: 'dates' });
  });
  parsed.forEach((p, i) => {
    if (p.kind === 'weekdays' && !used.has(i)) {
      used.add(i);
      groups.push({ lines: [p.line], cells: p.cells, kind: 'weekdays' });
    }
  });
  return groups.sort((a, b) => a.lines[0]!.cy - b.lines[0]!.cy);
}

export interface LayoutOptions {
  today: LocalDate;
  preferMDY: boolean;
}

export function analyseLayout(words: Word[], opts: LayoutOptions): Layout {
  const { lines, lineHeight } = groupLines(words);
  const headers = findHeaders(lines, lineHeight);
  const warnings: RotaWarning[] = [];
  const blocks: Block[] = [];
  const headerLineSet = new Set(headers.flatMap((h) => h.lines));
  let documentContext: DateContext | null = null;
  let previousLast: LocalDate | null = null;

  headers.forEach((h, k) => {
    const top = h.lines[0]!.cy;
    const bottom = h.lines[h.lines.length - 1]!.cy;
    const prevBottom = k > 0 ? headers[k - 1]!.lines[headers[k - 1]!.lines.length - 1]!.cy : -Infinity;
    const nextTop = k + 1 < headers.length ? headers[k + 1]!.lines[0]!.cy : Infinity;

    // Context: nearest line above this header (and below the previous one) that names a month or date.
    let context: DateContext | null = null;
    const above = lines.filter((l) => l.cy < top && l.cy > prevBottom && !headerLineSet.has(l));
    for (let i = above.length - 1; i >= 0 && !context; i--) context = parseContext(lineText(above[i]!), opts.preferMDY);
    if (k === 0) documentContext = context;
    if (!context && previousLast) {
      const next = addDays(previousLast, 1);
      const [y, m, d] = next.split('-').map(Number) as [number, number, number];
      context = { anchor: { y, m, d } };
    }
    if (!context) context = documentContext;

    const resolved = resolveHeaderDates(h.cells, context, opts.today, opts.preferMDY);
    warnings.push(...resolved.warnings);

    // Columns with geometry; insert placeholders where a header cell is missing.
    const base = h.cells.map((c, i) => {
      const { cx } = cellX(c);
      const r = resolved.columns[i]!;
      const ocr = Math.min(...c.words.map((w) => w.conf));
      const col: Column = {
        cx,
        date: r.date,
        confidence: r.date ? r.confidence * ocr : 0,
        evidence: { bbox: unionBox(c.words), text: evidenceText(c.words.map((w) => w.text).join(' ')) },
        placeholder: false,
      };
      if (r.note) col.note = r.note;
      if (!r.date && !r.note) col.note = 'Header date unreadable';
      return col;
    });
    const pitch = median(base.slice(1).map((c, i) => c.cx - base[i]!.cx)) || lineHeight * 4;
    const columns: Column[] = [];
    base.forEach((c, i) => {
      if (i > 0) {
        const prev = base[i - 1]!;
        const missing = Math.round((c.cx - prev.cx) / pitch) - 1;
        for (let m = 1; m <= missing && missing <= 6; m++) {
          columns.push({ cx: prev.cx + m * pitch, date: null, confidence: 0, note: 'Header date unreadable. Enter the date from the source.', placeholder: true });
        }
        if (missing > 0) warnings.push({ code: 'ambiguous_date', message: 'A date in the rota header could not be read. Enter it to continue.' });
      }
      columns.push(c);
    });
    // Suggest (never assume) a date for unreadable columns between two known, evenly spaced dates.
    columns.forEach((c, i) => {
      if (c.date) return;
      let l = i - 1;
      while (l >= 0 && !columns[l]!.date) l--;
      let r = i + 1;
      while (r < columns.length && !columns[r]!.date) r++;
      const left = columns[l]?.date;
      const right = columns[r]?.date;
      if (left && right && diffDays(left, right) === r - l) {
        const hint = `probably ${formatHuman(addDays(left, i - l))}. Confirm the date.`;
        c.note = c.note && !c.note.startsWith('Header date unreadable') ? `${c.note}; ${hint}` : `Header date unreadable; ${hint}`;
      }
    });
    if (base.some((c) => !c.date && !c.placeholder) && !resolved.warnings.length) {
      warnings.push({ code: 'ambiguous_date', message: 'A date in the rota header could not be read. Enter it to continue.' });
    }

    const labelRight = columns[0]!.cx - 0.55 * pitch;
    const rows: TableRow[] = [];
    const otherLines: Line[] = [];
    let current: TableRow | null = null;
    let lastLine: Line | null = null;
    for (const line of lines) {
      if (line.cy <= bottom || line.cy >= nextTop || headerLineSet.has(line)) continue;
      const labelWords = line.words.filter((w) => w.cx < labelRight);
      const cellWords = line.words.filter((w) => w.cx >= labelRight);
      let row: TableRow | null = null;
      if (labelWords.length) {
        row = { label: labelWords.map((w) => w.text).join(' '), labelWords, lines: [], cells: new Map() };
        rows.push(row);
      } else if (current && lastLine && line.y0 - lastLine.y1 < 1.0 * lineHeight) {
        row = current;
      }
      if (!row) {
        otherLines.push(line);
        continue;
      }
      row.lines.push(line);
      for (const w of cellWords) {
        let best = -1;
        let bestDist = Infinity;
        columns.forEach((c, i) => {
          const d = Math.abs(c.cx - w.cx);
          if (d < bestDist) {
            best = i;
            bestDist = d;
          }
        });
        if (best >= 0 && bestDist <= 0.6 * pitch) {
          const list = row.cells.get(best) ?? [];
          list.push(w);
          row.cells.set(best, list);
        }
      }
      current = row;
      lastLine = line;
    }
    const known = columns.map((c) => c.date).filter((d): d is LocalDate => d !== null).sort();
    if (known.length) previousLast = known[known.length - 1]!;
    blocks.push({ headerLines: h.lines, columns, pitch, labelRight, rows, otherLines });
  });

  if (!headers.length) warnings.push({ code: 'other', message: 'No date header was found in the rota.' });
  return { lines, lineHeight, blocks, warnings };
}
