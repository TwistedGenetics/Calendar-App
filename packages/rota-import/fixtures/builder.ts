// SYNTHETIC rota table builder. One table spec produces both
//  - an OcrDocument (words with bounding boxes and confidences, as an OCR engine
//    would return them) for unit tests, and
//  - an HTML page for rendering to PNG in the OCR benchmark.
// Every name, ward and schedule built with this is fictional.
import type { OcrDocument, OcrWord } from '@synclife/contracts';

/** A cell is one line of text, or several stacked lines. */
export type CellSpec = string | string[];

export interface TableBlockSpec {
  /** Line above this block's header, e.g. "Week commencing 7 Dec 2026". */
  caption?: string;
  /** Optional separate weekday header line above the date line. */
  weekdays?: string[];
  /** Date header cells, e.g. ["7", "8", ...] or ["Mon 07/12", ...]. */
  header: string[];
  headerLabel?: string;
  rows: { label: string; cells: CellSpec[] }[];
}

export interface TableSpec {
  title?: string[];
  blocks: TableBlockSpec[];
  footer?: string[];
}

export type WordRole = 'title' | 'caption' | 'weekday' | 'header' | 'label' | 'cell' | 'footer';

export interface BuildOptions {
  fontSize?: number;
  labelWidth?: number;
  colWidth?: number;
  rowHeight?: number;
  margin?: number;
  /** Per-word OCR confidence override (default 0.96). */
  confidence?: (w: { text: string; role: WordRole; rowLabel: string | null; col: number | null; block: number }) => number | undefined;
}

const DEFAULTS = { fontSize: 14, labelWidth: 150, colWidth: 76, rowHeight: 30, margin: 24 };

const lines = (c: CellSpec | undefined): string[] => (c === undefined ? [] : Array.isArray(c) ? c : [c]).filter((l) => l.trim() !== '');

/** Characters in the longest single line of any header or body cell. */
export function longestCellText(spec: TableSpec): number {
  let max = 0;
  for (const b of spec.blocks) {
    for (const t of [...b.header, ...(b.weekdays ?? [])]) max = Math.max(max, t.length);
    for (const r of b.rows) for (const c of r.cells) for (const l of lines(c)) max = Math.max(max, l.length);
  }
  return max;
}

export function buildOcrDocument(spec: TableSpec, options: BuildOptions = {}): OcrDocument {
  const o = { ...DEFAULTS, ...options };
  const charW = o.fontSize * 0.6;
  // Columns are wide enough for the longest line of text, like a real printed table.
  o.colWidth = Math.max(o.colWidth, Math.ceil(longestCellText(spec) * charW + 16));
  const words: OcrWord[] = [];
  const maxCols = Math.max(...spec.blocks.map((b) => b.header.length));
  const width = o.margin * 2 + o.labelWidth + maxCols * o.colWidth;
  let y = o.margin;

  const place = (text: string, x0: number, yTop: number, ctx: { role: WordRole; rowLabel: string | null; col: number | null; block: number }, centreIn?: number) => {
    const parts = text.split(/\s+/).filter(Boolean);
    const total = parts.reduce((s, p) => s + p.length * charW, 0) + Math.max(0, parts.length - 1) * charW;
    let x = centreIn !== undefined ? x0 + (centreIn - total) / 2 : x0;
    const y0 = yTop + (o.rowHeight - o.fontSize) / 2;
    for (const p of parts) {
      const w = p.length * charW;
      const confidence = o.confidence?.({ text: p, ...ctx }) ?? 0.96;
      words.push({ text: p, confidence, bbox: { x0: Math.round(x), y0: Math.round(y0), x1: Math.round(x + w), y1: Math.round(y0 + o.fontSize) } });
      x += w + charW;
    }
  };

  for (const t of spec.title ?? []) {
    place(t, o.margin, y, { role: 'title', rowLabel: null, col: null, block: -1 });
    y += o.rowHeight;
  }
  spec.blocks.forEach((b, bi) => {
    if (b.caption) {
      y += o.rowHeight * 0.5;
      place(b.caption, o.margin, y, { role: 'caption', rowLabel: null, col: null, block: bi });
      y += o.rowHeight;
    }
    const colX = (i: number) => o.margin + o.labelWidth + i * o.colWidth;
    if (b.weekdays) {
      b.weekdays.forEach((t, i) => place(t, colX(i), y, { role: 'weekday', rowLabel: null, col: i, block: bi }, o.colWidth));
      y += o.rowHeight;
    }
    if (b.headerLabel) place(b.headerLabel, o.margin + 6, y, { role: 'header', rowLabel: null, col: null, block: bi });
    b.header.forEach((t, i) => place(t, colX(i), y, { role: 'header', rowLabel: null, col: i, block: bi }, o.colWidth));
    y += o.rowHeight;
    for (const row of b.rows) {
      const height = Math.max(1, ...row.cells.map((c) => lines(c).length));
      // Stacked lines sit 0.7 row heights apart; the label is level with the first line.
      const lineGap = 0.7 * o.rowHeight;
      const rowH = o.rowHeight + (height - 1) * lineGap;
      place(row.label, o.margin + 6, y, { role: 'label', rowLabel: row.label, col: null, block: bi });
      row.cells.forEach((c, i) => {
        lines(c).forEach((l, li) => place(l, colX(i), y + li * lineGap, { role: 'cell', rowLabel: row.label, col: i, block: bi }, o.colWidth));
      });
      y += rowH;
    }
  });
  for (const f of spec.footer ?? []) {
    y += o.rowHeight * 0.5;
    place(f, o.margin, y, { role: 'footer', rowLabel: null, col: null, block: -1 });
    y += o.rowHeight;
  }
  return { width, height: Math.round(y + o.margin), words };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface HtmlStyle {
  fontFamily?: string;
  fontSize?: number;
  colWidth?: number;
  labelWidth?: number;
  zebra?: boolean;
  borders?: string;
}

/** CSS and markup of the rota sheet (no scripts, no external resources). */
export function renderSheet(spec: TableSpec, style: HtmlStyle = {}): { css: string; html: string } {
  const s = { fontFamily: 'Arial, Helvetica, sans-serif', fontSize: 15, colWidth: 78, labelWidth: 150, zebra: false, borders: '1px solid #9a9a9a', ...style };
  s.colWidth = Math.max(s.colWidth, Math.ceil(longestCellText(spec) * s.fontSize * 0.62 + 12));
  const cell = (c: CellSpec | undefined) => lines(c).map(esc).join('<br>');
  const blocks = spec.blocks
    .map((b) => {
      const cols = b.header.length;
      const head = [
        b.weekdays ? `<tr><th></th>${b.weekdays.map((w) => `<th>${esc(w)}</th>`).join('')}</tr>` : '',
        `<tr><th class="lab">${esc(b.headerLabel ?? '')}</th>${b.header.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>`,
      ].join('');
      const body = b.rows
        .map((r, i) => `<tr class="${s.zebra && i % 2 ? 'z' : ''}"><td class="lab">${esc(r.label)}</td>${Array.from({ length: cols }, (_, k) => `<td>${cell(r.cells[k])}</td>`).join('')}</tr>`)
        .join('');
      return `${b.caption ? `<p class="cap">${esc(b.caption)}</p>` : ''}<table>${head}${body}</table>`;
    })
    .join('');
  const css = `#sheet{display:inline-block;padding:24px;color:#111;font-family:${s.fontFamily};font-size:${s.fontSize}px}
#sheet h1{font-size:${Math.round(s.fontSize * 1.3)}px;margin:0 0 10px}
#sheet .cap{font-weight:bold;margin:14px 0 6px}
#sheet table{border-collapse:collapse;table-layout:fixed}
#sheet th,#sheet td{border:${s.borders};width:${s.colWidth}px;height:${Math.round(s.fontSize * 2)}px;text-align:center;padding:2px 4px}
#sheet th.lab,#sheet td.lab{width:${s.labelWidth}px;text-align:left}
#sheet tr.z td{background:#eef1f4}
#sheet .foot{margin-top:12px}`;
  const html = `<div id="sheet">${(spec.title ?? []).map((t, i) => (i === 0 ? `<h1>${esc(t)}</h1>` : `<p>${esc(t)}</p>`)).join('')}${blocks}${(spec.footer ?? []).map((f) => `<p class="foot">${esc(f)}</p>`).join('')}</div>`;
  return { css, html };
}

/** Plain HTML table for the benchmark renderer (no scripts, no external resources). */
export function renderHtml(spec: TableSpec, style: HtmlStyle = {}): string {
  const { css, html } = renderSheet(spec, style);
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#fff}
#sheet{background:#fff}
${css}
</style></head><body>${html}</body></html>`;
}
