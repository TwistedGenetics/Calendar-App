// Geometric transforms: rotation (deskew), perspective rectification from four
// corners, and point mapping so word boxes can be traced back to the source photo.
import { sampleBilinear, type GrayImage } from './raster';

export interface Point {
  x: number;
  y: number;
}

/** Maps a point of a transformed image back to the image it was made from. */
export type PointMap = (p: Point) => Point;

/**
 * A serialisable PointMap (so a worker can hand it back with the image): scale, the inverse
 * of a deskew rotation, or a homography from the rectified page to the photo.
 */
export type TransformStep =
  | { kind: 'scale'; fx: number; fy: number }
  | { kind: 'rotate'; cos: number; sin: number; cx: number; cy: number; ox: number; oy: number }
  | { kind: 'homography'; h: number[] };

export function applyStep(step: TransformStep, p: Point): Point {
  switch (step.kind) {
    case 'scale':
      return { x: p.x * step.fx, y: p.y * step.fy };
    case 'rotate': {
      const dx = p.x - step.ox;
      const dy = p.y - step.oy;
      return { x: dx * step.cos - dy * step.sin + step.cx, y: dx * step.sin + dy * step.cos + step.cy };
    }
    case 'homography':
      return applyHomography(step.h, p);
  }
}

/** Applies steps from the last transform back to the first (output -> source). */
export function applySteps(steps: readonly TransformStep[], p: Point): Point {
  let q = p;
  for (let i = steps.length - 1; i >= 0; i--) q = applyStep(steps[i]!, q);
  return q;
}

/**
 * Levels content whose text lines slope by `skewDeg` (positive: lines go down to the
 * right, y axis pointing down). The canvas grows so no corner is cut; new area is `fill`.
 */
export function rotateToLevel(g: GrayImage, skewDeg: number, fill = 255): { image: GrayImage; toSource: PointMap; step: TransformStep } {
  const t = (skewDeg * Math.PI) / 180;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  const w = Math.ceil(Math.abs(g.width * cos) + Math.abs(g.height * sin));
  const h = Math.ceil(Math.abs(g.width * sin) + Math.abs(g.height * cos));
  const cx = g.width / 2;
  const cy = g.height / 2;
  const ox = w / 2;
  const oy = h / 2;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const dy = y + 0.5 - oy;
    for (let x = 0; x < w; x++) {
      const dx = x + 0.5 - ox;
      const sx = dx * cos - dy * sin + cx - 0.5;
      const sy = dx * sin + dy * cos + cy - 0.5;
      out[y * w + x] = sampleBilinear(g, sx, sy, fill);
    }
  }
  const step: TransformStep = { kind: 'rotate', cos, sin, cx, cy, ox, oy };
  return { image: { width: w, height: h, data: out }, toSource: (p) => applyStep(step, p), step };
}

/** 3x3 homography as 9 numbers (row-major, h[8] = 1). */
export type Homography = number[];

/** Solves the homography that maps `from[i]` to `to[i]` (four point pairs). Null when degenerate. */
export function solveHomography(from: Point[], to: Point[]): Homography | null {
  if (from.length !== 4 || to.length !== 4) return null;
  const a: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = from[i]!;
    const { x: u, y: v } = to[i]!;
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    a.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  // Gaussian elimination with partial pivoting on the 8x9 augmented matrix.
  for (let c = 0; c < 8; c++) {
    let pivot = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[pivot]![c]!)) pivot = r;
    if (Math.abs(a[pivot]![c]!) < 1e-12) return null;
    [a[c], a[pivot]] = [a[pivot]!, a[c]!];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = a[r]![c]! / a[c]![c]!;
      for (let k = c; k < 9; k++) a[r]![k]! -= f * a[c]![k]!;
    }
  }
  const h = a.map((row, i) => row[8]! / row[i]!);
  h.push(1);
  return h.every(Number.isFinite) ? h : null;
}

export function applyHomography(h: Homography, p: Point): Point {
  const d = h[6]! * p.x + h[7]! * p.y + h[8]!;
  return { x: (h[0]! * p.x + h[1]! * p.y + h[2]!) / d, y: (h[3]! * p.x + h[4]! * p.y + h[5]!) / d };
}

/**
 * Rectifies the quadrilateral `quad` (top-left, top-right, bottom-right, bottom-left, in
 * source pixels) into a `width` x `height` image.
 */
export function warpQuad(g: GrayImage, quad: Point[], width: number, height: number, fill = 255): { image: GrayImage; toSource: PointMap; step: TransformStep } | null {
  width = Math.max(8, Math.round(width));
  height = Math.max(8, Math.round(height));
  const h = solveHomography(
    [
      { x: 0, y: 0 },
      { x: width, y: 0 },
      { x: width, y: height },
      { x: 0, y: height },
    ],
    quad,
  );
  if (!h) return null;
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const py = y + 0.5;
    for (let x = 0; x < width; x++) {
      const px = x + 0.5;
      const d = h[6]! * px + h[7]! * py + h[8]!;
      const sx = (h[0]! * px + h[1]! * py + h[2]!) / d - 0.5;
      const sy = (h[3]! * px + h[4]! * py + h[5]!) / d - 0.5;
      out[y * width + x] = sampleBilinear(g, sx, sy, fill);
    }
  }
  return { image: { width, height, data: out }, toSource: (p) => applyHomography(h, p), step: { kind: 'homography', h } };
}

export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** Polygon area (shoelace), absolute. */
export function polygonArea(points: Point[]): number {
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

/** Convex hull (Andrew's monotone chain), counter-clockwise in a y-down frame's maths sense. */
export function convexHull(points: Point[]): Point[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return pts;
  const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Point[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

/** Simplifies a convex polygon to `n` vertices by repeatedly dropping the vertex whose removal loses the least area. */
export function simplifyPolygon(poly: Point[], n: number): Point[] {
  const p = [...poly];
  const tri = (a: Point, b: Point, c: Point) => Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / 2;
  while (p.length > n) {
    let best = 0;
    let bestArea = Infinity;
    for (let i = 0; i < p.length; i++) {
      const area = tri(p[(i - 1 + p.length) % p.length]!, p[i]!, p[(i + 1) % p.length]!);
      if (area < bestArea) {
        bestArea = area;
        best = i;
      }
    }
    p.splice(best, 1);
  }
  return p;
}

/** Orders four corners as top-left, top-right, bottom-right, bottom-left. */
export function orderCorners(q: Point[]): Point[] {
  const c = { x: q.reduce((s, p) => s + p.x, 0) / q.length, y: q.reduce((s, p) => s + p.y, 0) / q.length };
  const sorted = [...q].sort((a, b) => Math.atan2(a.y - c.y, a.x - c.x) - Math.atan2(b.y - c.y, b.x - c.x));
  // atan2 order in a y-down frame starts near the left (-pi) and goes TL, TR, BR, BL.
  let start = 0;
  let best = Infinity;
  sorted.forEach((p, i) => {
    if (p.x + p.y < best) {
      best = p.x + p.y;
      start = i;
    }
  });
  return [0, 1, 2, 3].map((k) => sorted[(start + k) % 4]!);
}
