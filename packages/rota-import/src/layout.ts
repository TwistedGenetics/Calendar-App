// Table layout analysis: finds date-header blocks (one per week or rota page),
// derives date columns from header geometry, and groups the lines below each
// header into rows (a label in the left-hand column starts a row; lines without
// a label continue the previous row, e.g. stacked times in one cell).
import type { BoundingBox, LocalDate, RotaWarning } from '@synclife/contracts';
import { addDays, diffDays, formatHuman, isValidYmd, parseLocalDate, toLocalDate, weekdayOf } from './dates';
import { cellX, headerLineKind, monthWord, nearestYear, parseContext, parseHeaderCells, resolveHeaderDates, weekdayWord, type DateContext, type HeaderCell } from './header';
import { estimateWordSkew, evidenceBox, groupLines, lineText, median, rotateWords, type Line, type Word } from './words';
import { evidenceText } from './text';

export interface Column {
  cx: number;
  date: LocalDate | null;
  /** Includes the OCR confidence of the header words. */
  confidence: number;
  evidence?: { bbox: BoundingBox; text: string };
  note?: string;
  placeholder: boolean;
  /** Where a known date came from (v0.3 FieldEvidence.source). */
  source?: 'printed' | 'inferred';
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
  /** Text-line slope found in the OCR word boxes (degrees); the layout was levelled by it. */
  skew: number;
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
      // The adjacent line is a weekday line for these dates when it is close (table rows are
      // 2-4 text heights tall) and its weekdays sit over the date columns.
      if (!q || q.kind !== 'weekdays' || used.has(j) || Math.abs(q.line.cy - p.line.cy) > 6 * lineHeight) continue;
      const aligned = q.cells.filter((wc) => cells.some((c) => Math.abs(cellX(c).cx - cellX(wc).cx) <= 0.5 * pitch)).length;
      if (aligned < 0.6 * q.cells.length && Math.abs(q.line.cy - p.line.cy) > 4 * lineHeight) continue;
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

/** Words that are only rule fragments or stray punctuation ("|", "!", "'") carry no rota content. */
const NOISE_WORD = /^[|!¦‖'"‘’“”`_~.,:;\\]+$/;

export function analyseLayout(allWords: Word[], opts: LayoutOptions): Layout {
  const kept = allWords.filter((w) => !NOISE_WORD.test(w.text));
  // A page photographed at an angle is levelled first so rows do not run into each other.
  const skew = estimateWordSkew(kept);
  const words = rotateWords(kept, skew);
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
        evidence: { bbox: evidenceBox(c.words), text: evidenceText(c.words.map((w) => w.text).join(' ')) },
        placeholder: false,
      };
      if (r.note) col.note = r.note;
      if (r.date) col.source = r.source ?? 'printed';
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
    // Columns whose header cell is unreadable at either edge of the table ("?" or nothing over
    // the first or last day): cells in the body line up there, one pitch beyond the known columns.
    const bodyLines = lines.filter((l) => l.cy > bottom && l.cy < nextTop && !headerLineSet.has(l));
    const labelEnd = (l: Line) => {
      let end = l.words[0]!.bbox.x1;
      for (let k = 1; k < l.words.length && l.words[k]!.bbox.x0 - end <= 1.2 * lineHeight; k++) end = l.words[k]!.bbox.x1;
      return end;
    };
    const headerWordsAt = (x: number) => h.lines.flatMap((l) => l.words).filter((w) => Math.abs(w.cx - x) < 0.35 * pitch);
    const labelledColumn = (x: number) => headerWordsAt(x).some((w) => /[A-Za-z]{3,}/.test(w.text) && weekdayWord(w.text) === null && monthWord(w.text) === null);
    const support = (x: number, left: boolean) =>
      bodyLines.filter((l) => l.words.some((w) => Math.abs(w.cx - x) < 0.3 * pitch && (!left || w.bbox.x0 > labelEnd(l)))).length;
    const need = Math.max(1, Math.ceil(0.3 * bodyLines.filter((l) => l.words.length > 1).length));
    for (let k = 1; k <= 2 && columns.length; k++) {
      const x = columns[0]!.cx - pitch;
      if (x < 0 || labelledColumn(x) || support(x, true) < need) break;
      columns.unshift({ cx: x, date: null, confidence: 0, note: 'Header date unreadable. Enter the date from the source.', placeholder: true });
      warnings.push({ code: 'ambiguous_date', message: 'A date in the rota header could not be read. Enter it to continue.' });
    }
    for (let k = 1; k <= 2 && columns.length; k++) {
      const x = columns[columns.length - 1]!.cx + pitch;
      if (labelledColumn(x) || support(x, false) < need) break;
      columns.push({ cx: x, date: null, confidence: 0, note: 'Header date unreadable. Enter the date from the source.', placeholder: true });
      warnings.push({ code: 'ambiguous_date', message: 'A date in the rota header could not be read. Enter it to continue.' });
    }

    // Suggest (never assume) a date for unreadable columns between two known, evenly spaced dates.
    columns.forEach((c, i) => {
      if (c.date) return;
      let l = i - 1;
      while (l >= 0 && !columns[l]!.date) l--;
      let r = i + 1;
      while (r < columns.length && !columns[r]!.date) r++;
      const left = columns[l]?.date;
      const right = columns[r]?.date;
      // Two known neighbours with daily spacing, or (at an edge) two known daily-spaced columns on one side.
      const daily = (a: number, b: number) => !!columns[a]?.date && !!columns[b]?.date && diffDays(columns[a]!.date!, columns[b]!.date!) === b - a;
      let probable: LocalDate | null = null;
      if (left && right) probable = diffDays(left, right) === r - l ? addDays(left, i - l) : null;
      else if (right && daily(r, r + 1)) probable = addDays(right, i - r);
      else if (left && daily(l - 1, l)) probable = addDays(left, i - l);
      if (probable) {
        const hint = `probably ${formatHuman(probable)}. Confirm the date.`;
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
    // A personal multi-week grid: weekday columns (Mon..Sun) and one row per week labelled with
    // its date ("w/c 07/12/2026", "7 Dec"). Each week becomes a block whose only row is labelled
    // with the sheet's title lines, so the user's name must be printed there to be read at all.
    const weekdayOnly = h.cells.every((c) => c.day === null && c.numeric === null && c.weekday !== null);
    const weekRows = weekdayOnly ? rows.map((r) => ({ r, anchor: parseContext(r.label, opts.preferMDY)?.anchor })).filter((x) => x.anchor) : [];
    if (weekRows.length && weekRows.length >= 0.6 * rows.length) {
      const owner = above.slice(-3);
      const ownerWords = owner.flatMap((l) => l.words);
      const weekdayAt = (cx: number) => h.cells.find((c) => Math.abs(cellX(c).cx - cx) < 0.3 * pitch)?.weekday ?? null;
      const firstWeekday = weekdayAt(columns[0]!.cx);
      const todayYmd = parseLocalDate(opts.today);
      for (let i = warnings.length - 1; i >= 0; i--) if (/weekdays but no dates/.test(warnings[i]!.message)) warnings.splice(i, 1);
      for (const { r, anchor } of weekRows) {
        const a = anchor!;
        const y = a.y ?? context?.year ?? nearestYear(a.m, a.d, todayYmd);
        const start = isValidYmd({ y, m: a.m, d: a.d }) ? toLocalDate({ y, m: a.m, d: a.d }) : null;
        const ok = start !== null && (firstWeekday === null || weekdayOf(start) === firstWeekday);
        if (!ok) warnings.push({ code: 'ambiguous_date', message: 'A week in the rota starts on a date that does not match its first weekday. Enter those dates.' });
        const weekCols: Column[] = columns.map((c) => {
          const wd = weekdayAt(c.cx);
          if (!ok || wd === null) return { cx: c.cx, date: null, confidence: 0, note: 'Date unclear for this week. Enter the date from the source.', placeholder: c.placeholder };
          const date = addDays(start!, (wd - weekdayOf(start!) + 7) % 7);
          const col: Column = { cx: c.cx, date, confidence: a.y !== undefined || context?.year !== undefined ? 0.95 : 0.8, evidence: { bbox: evidenceBox(r.labelWords), text: evidenceText(r.label) }, placeholder: false, source: 'inferred' };
          if (a.y === undefined && context?.year === undefined) col.note = 'Year not printed; taken as the nearest matching year';
          return col;
        });
        const row: TableRow = { label: owner.map(lineText).join(' '), labelWords: ownerWords, lines: r.lines, cells: r.cells };
        blocks.push({ headerLines: h.lines, columns: weekCols, pitch, labelRight, rows: ownerWords.length ? [row] : [], otherLines: [] });
      }
      const dates = blocks.flatMap((b) => b.columns.map((c) => c.date)).filter((d): d is LocalDate => d !== null).sort();
      if (dates.length && parseLocalDate(dates[0]!).y !== parseLocalDate(dates[dates.length - 1]!).y) {
        warnings.push({ code: 'year_rollover', message: `The rota runs into ${parseLocalDate(dates[dates.length - 1]!).y}. Check the year on the later dates.` });
      }
      if (dates.length) previousLast = dates[dates.length - 1]!;
      return;
    }

    const known = columns.map((c) => c.date).filter((d): d is LocalDate => d !== null).sort();
    if (known.length) previousLast = known[known.length - 1]!;
    blocks.push({ headerLines: h.lines, columns, pitch, labelRight, rows, otherLines });
  });

  if (!headers.length) warnings.push({ code: 'other', message: 'No date header was found in the rota.' });
  return { skew, lines, lineHeight, blocks, warnings };
}

/**
 * False when a row picked up fragments of other rows. A continuation line (no label)
 * may stack more text inside one cell (times under a code, a long note) and may complete
 * cells that wrap above and below the row's centre line; a continuation line with codes
 * (not times) in two or more columns is a piece of a neighbouring row, which is what a
 * sloping or curved row looks like in a photo taken at an angle.
 */
export function rowIsCoherent(row: TableRow): boolean {
  const columnOf = new Map<Word, number>();
  for (const [col, ws] of row.cells) for (const w of ws) columnOf.set(w, col);
  const first = row.lines[0];
  if (!first) return true;
  const above = new Set<number>();
  const below = new Set<number>();
  for (const line of row.lines.slice(1)) {
    for (const w of line.words) {
      const c = columnOf.get(w);
      if (c !== undefined) (line.cy < first.cy ? above : below).add(c);
    }
  }
  let foreign = 0;
  for (const line of row.lines.slice(1)) {
    const cols = new Set<number>();
    let words = 0;
    for (const w of line.words) {
      const c = columnOf.get(w);
      if (c === undefined || /\d/.test(w.text)) continue; // times and breaks may sit under a code
      if (above.has(c) && below.has(c)) continue; // a cell wrapping around the centre line
      cols.add(c);
      words++;
    }
    // Text stacked inside one cell stays in one column; a fragment of another row spans several.
    if (cols.size >= 2) foreign += words;
  }
  return foreign < 2;
}
