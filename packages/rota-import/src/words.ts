// Geometry primitives: OCR words grouped into text lines by vertical position.
import type { BoundingBox, OcrDocument } from '@synclife/contracts';
import { cleanText } from './text';

export interface Word {
  text: string;
  conf: number;
  bbox: BoundingBox;
  cx: number;
  cy: number;
  h: number;
}

export interface Line {
  words: Word[];
  y0: number;
  y1: number;
  cy: number;
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export function toWords(doc: OcrDocument): Word[] {
  const words: Word[] = [];
  for (const w of doc.words) {
    const text = cleanText(w.text);
    if (!text) continue;
    const { x0, y0, x1, y1 } = w.bbox;
    words.push({ text, conf: w.confidence, bbox: { x0, y0, x1, y1 }, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, h: Math.max(1, y1 - y0) });
  }
  return words;
}

export function unionBox(words: Word[]): BoundingBox {
  return {
    x0: Math.min(...words.map((w) => w.bbox.x0)),
    y0: Math.min(...words.map((w) => w.bbox.y0)),
    x1: Math.max(...words.map((w) => w.bbox.x1)),
    y1: Math.max(...words.map((w) => w.bbox.y1)),
  };
}

/**
 * Clusters words into lines: a word joins the line whose centre is closest to its
 * own, provided it is within half a typical word height and does not overlap a
 * word already on that line horizontally (stacked text in one cell stays on
 * separate lines).
 */
export function groupLines(words: Word[]): { lines: Line[]; lineHeight: number } {
  const lineHeight = median(words.map((w) => w.h)) || 10;
  const sorted = [...words].sort((a, b) => a.cy - b.cy || a.bbox.x0 - b.bbox.x0);
  const lines: (Line & { sum: number })[] = [];
  for (const w of sorted) {
    let best: (Line & { sum: number }) | null = null;
    let bestDist = Infinity;
    for (let i = lines.length - 1; i >= 0 && i >= lines.length - 6; i--) {
      const line = lines[i]!;
      const dist = Math.abs(line.cy - w.cy);
      if (dist > 0.5 * Math.max(lineHeight, Math.min(w.h, 2 * lineHeight))) continue;
      const overlaps = line.words.some((o) => Math.min(o.bbox.x1, w.bbox.x1) - Math.max(o.bbox.x0, w.bbox.x0) > 0.3 * Math.min(o.bbox.x1 - o.bbox.x0, w.bbox.x1 - w.bbox.x0));
      if (overlaps) continue;
      if (dist < bestDist) {
        best = line;
        bestDist = dist;
      }
    }
    if (best) {
      best.words.push(w);
      best.sum += w.cy;
      best.cy = best.sum / best.words.length;
      best.y0 = Math.min(best.y0, w.bbox.y0);
      best.y1 = Math.max(best.y1, w.bbox.y1);
    } else {
      lines.push({ words: [w], y0: w.bbox.y0, y1: w.bbox.y1, cy: w.cy, sum: w.cy });
    }
  }
  const out: Line[] = lines
    .map(({ words: ws, y0, y1, cy }) => ({ words: ws.sort((a, b) => a.bbox.x0 - b.bbox.x0), y0, y1, cy }))
    .sort((a, b) => a.cy - b.cy);
  return { lines: out, lineHeight };
}

export const lineText = (line: { words: Word[] }): string => line.words.map((w) => w.text).join(' ');
