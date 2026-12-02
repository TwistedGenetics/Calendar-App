// Geometry primitives: OCR words grouped into text lines by vertical position.
import type { BoundingBox, OcrDocument } from '@synclife/contracts';
import { cleanText } from './text';

export interface Word {
  text: string;
  conf: number;
  /** Box used for layout (levelled when the page is skewed). */
  bbox: BoundingBox;
  /** Box as recognised, in source image pixels (used for evidence). */
  src: BoundingBox;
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
    words.push({ text, conf: w.confidence, bbox: { x0, y0, x1, y1 }, src: { x0, y0, x1, y1 }, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, h: Math.max(1, y1 - y0) });
  }
  return words;
}

/** Evidence box: union of the words' boxes as recognised (source image pixels). */
export function evidenceBox(words: Word[]): BoundingBox {
  return {
    x0: Math.min(...words.map((w) => w.src.x0)),
    y0: Math.min(...words.map((w) => w.src.y0)),
    x1: Math.max(...words.map((w) => w.src.x1)),
    y1: Math.max(...words.map((w) => w.src.y1)),
  };
}

/**
 * Estimated slope of the text lines (degrees, positive = down to the right) from pairs
 * of neighbouring words of similar height, refined over a few rounds so that pages
 * photographed at an angle are levelled before rows are grouped. 0 when unclear.
 */
export function estimateWordSkew(words: Word[]): number {
  let total = 0;
  let current = words;
  for (let round = 0; round < 4; round++) {
    const angles: number[] = [];
    const byX = [...current].sort((a, b) => a.bbox.x0 - b.bbox.x0);
    for (const a of current) {
      let best: Word | null = null;
      let bestGap = Infinity;
      for (const b of byX) {
        if (b === a || b.bbox.x0 < a.bbox.x1 - 0.2 * a.h) continue;
        const gap = b.bbox.x0 - a.bbox.x1;
        if (gap > 12 * a.h) break;
        if (Math.abs(b.cy - a.cy) > 0.45 * Math.min(a.h, b.h) || Math.max(a.h, b.h) > 1.6 * Math.min(a.h, b.h)) continue;
        if (gap < bestGap) {
          best = b;
          bestGap = gap;
        }
      }
      if (best && best.cx - a.cx > 2 * a.h) angles.push((Math.atan2(best.cy - a.cy, best.cx - a.cx) * 180) / Math.PI);
    }
    if (angles.length < 8) break;
    const step = median(angles);
    if (Math.abs(step) < 0.05) break;
    total += step;
    current = rotateWords(words, total);
  }
  return Math.abs(total) < 0.3 ? 0 : Math.round(total * 100) / 100;
}

/** Layout boxes rotated by -angle about the origin (source boxes are kept for evidence). */
export function rotateWords(words: Word[], angle: number): Word[] {
  if (!angle) return words;
  const t = (angle * Math.PI) / 180;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  return words.map((w) => {
    const cx = (w.src.x0 + w.src.x1) / 2;
    const cy = (w.src.y0 + w.src.y1) / 2;
    const nx = cx * cos + cy * sin;
    const ny = -cx * sin + cy * cos;
    const hw = (w.src.x1 - w.src.x0) / 2;
    const hh = (w.src.y1 - w.src.y0) / 2;
    return { ...w, bbox: { x0: nx - hw, y0: ny - hh, x1: nx + hw, y1: ny + hh }, cx: nx, cy: ny };
  });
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
