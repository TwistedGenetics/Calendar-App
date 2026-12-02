// Measurements on photographed documents: skew angle (projection profiles), the
// paper's outline (bright region against a darker background) and the typical text
// height (connected components). Pure TypeScript; every function bounds its own cost.
import { boundedCopy, flattenBackground, otsuThreshold } from './enhance';
import { convexHull, orderCorners, polygonArea, simplifyPolygon, type Point } from './geometry';
import { boxBlur, type GrayImage } from './raster';

export interface SkewEstimate {
  /** Degrees; positive means text lines go down to the right. */
  angle: number;
  /** 0..1: how clearly one angle beats the others. */
  confidence: number;
}

/**
 * Projection-profile skew estimate (Postl): ink pixels are projected along each
 * candidate angle and the angle with the sharpest row profile wins (text lines and
 * table rules give tall, narrow peaks when they are level). Coarse 0.5 degree search
 * in +-maxAngle, then 0.05 degree refinement.
 */
export function estimateSkew(g: GrayImage, maxAngle = 20): SkewEstimate {
  const { image } = boundedCopy(g, 1000);
  const flat = flattenBackground(image, Math.max(6, Math.round(Math.max(image.width, image.height) / 60)));
  const t = Math.min(otsuThreshold(flat), 200);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let y = 0; y < flat.height; y++) {
    for (let x = 0; x < flat.width; x++) {
      if (flat.data[y * flat.width + x]! <= t) {
        xs.push(x);
        ys.push(y);
      }
    }
  }
  if (xs.length < 50) return { angle: 0, confidence: 0 };
  const step = Math.max(1, Math.floor(xs.length / 120_000));
  const span = flat.width + flat.height;
  const bins = new Float64Array(Math.ceil(span * 2) + 4);
  const score = (deg: number) => {
    const tan = Math.tan((deg * Math.PI) / 180);
    bins.fill(0);
    const offset = flat.width * Math.abs(tan) + 2;
    for (let i = 0; i < xs.length; i += step) {
      const b = Math.round(ys[i]! - xs[i]! * tan + offset);
      if (b >= 0 && b < bins.length) bins[b]!++;
    }
    let s = 0;
    for (let i = 1; i < bins.length; i++) {
      const d = bins[i]! - bins[i - 1]!;
      s += d * d;
    }
    return s;
  };
  const coarse: { a: number; s: number }[] = [];
  for (let a = -maxAngle; a <= maxAngle + 1e-9; a += 0.5) coarse.push({ a, s: score(a) });
  let best = coarse.reduce((m, c) => (c.s > m.s ? c : m));
  for (let a = best.a - 0.5; a <= best.a + 0.5 + 1e-9; a += 0.05) {
    const s = score(a);
    if (s > best.s) best = { a, s };
  }
  const sorted = coarse.map((c) => c.s).sort((x, y) => x - y);
  const median = sorted[sorted.length >> 1]! || 1;
  const confidence = Math.max(0, Math.min(1, (best.s / median - 1) / 2));
  return { angle: Math.round(best.a * 100) / 100, confidence: Math.round(confidence * 1000) / 1000 };
}

export interface PaperEstimate {
  /** Corners in source pixels: top-left, top-right, bottom-right, bottom-left. */
  quad: Point[];
  /** 0..1 */
  confidence: number;
}

/**
 * Finds a sheet of paper that is clearly brighter than its surroundings. Large bright
 * regions are merged (so a shadow across the sheet does not cut it in two), their
 * convex hull is reduced to four corners, and the result is rejected unless it is a
 * plausible quadrilateral covering a large part of the photo. Returns null when the
 * paper fills the frame or no confident outline exists (the photo is then used as is).
 */
export function detectPaper(g: GrayImage): PaperEstimate | null {
  const r = analysePaper(g);
  return 'quad' in r ? r : null;
}

/** detectPaper with the reason when no outline is used (for reports and tuning). */
export function analysePaper(g: GrayImage): PaperEstimate | { reason: string } {
  const { image: s, factor } = boundedCopy(g, 600);
  const no = (reason: string) => ({ reason });
  const { width: w, height: h } = s;
  const blurred = boxBlur(s, 2);
  const t = otsuThreshold(blurred);
  let dark = 0;
  let darkN = 0;
  let light = 0;
  let lightN = 0;
  for (let i = 0; i < blurred.data.length; i++) {
    const v = blurred.data[i]!;
    if (v > t) {
      light += v;
      lightN++;
    } else {
      dark += v;
      darkN++;
    }
  }
  if (!darkN || !lightN) return no('uniform image');
  const darkMean = dark / darkN;
  const lightMean = light / lightN;
  if (lightMean - darkMean < 45 || darkN < 0.04 * w * h) return no('paper not distinct from background');

  // Seeds: large bright components above Otsu's threshold. Then region growing into
  // neighbours that are at most ~10% darker than the pixel they are reached from, so
  // slow lighting gradients and vignetting are followed but the sharp paper edge is not.
  const inPaper = new Uint8Array(w * h);
  const label = new Int32Array(w * h).fill(-1);
  const queue = new Int32Array(w * h);
  const sizes: number[] = [];
  for (let start = 0; start < w * h; start++) {
    if (label[start] !== -1 || blurred.data[start]! <= t) continue;
    const id = sizes.length;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    label[start] = id;
    while (head < tail) {
      const p = queue[head++]!;
      const x = p % w;
      for (const q of [p - 1, p + 1, p - w, p + w]) {
        if (q < 0 || q >= w * h || (q === p - 1 && x === 0) || (q === p + 1 && x === w - 1)) continue;
        if (label[q] === -1 && blurred.data[q]! > t) {
          label[q] = id;
          queue[tail++] = q;
        }
      }
    }
    sizes.push(tail);
  }
  const floor = darkMean + 0.25 * (lightMean - darkMean);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < w * h; i++) {
    if (label[i]! >= 0 && sizes[label[i]!]! >= 0.02 * w * h) {
      inPaper[i] = 1;
      queue[tail++] = i;
    }
  }
  if (tail < 0.15 * w * h) return no('no large bright region');
  while (head < tail) {
    const p = queue[head++]!;
    const x = p % w;
    const v = s.data[p]!;
    for (const q of [p - 1, p + 1, p - w, p + w]) {
      if (q < 0 || q >= w * h || (q === p - 1 && x === 0) || (q === p + 1 && x === w - 1) || inPaper[q]) continue;
      const u = s.data[q]!;
      if (u >= 0.9 * v && u >= floor) {
        inPaper[q] = 1;
        queue[tail++] = q;
      }
    }
  }
  const boundary: Point[] = [];
  let area = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!inPaper[p]) continue;
      area++;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || !inPaper[p - 1] || !inPaper[p + 1] || !inPaper[p - w] || !inPaper[p + w]) boundary.push({ x: x + 0.5, y: y + 0.5 });
    }
  }
  const hull = convexHull(boundary);
  if (hull.length < 4) return no('outline too small');
  const quad = fitQuad(hull);
  if (!quad) return no('no four sides');
  const quadArea = polygonArea(quad);
  const hullArea = polygonArea(hull);
  if (quadArea < 0.15 * w * h || hullArea / quadArea < 0.9 || hullArea / quadArea > 1.05) return no(`not a quadrilateral (${(hullArea / quadArea).toFixed(2)})`);
  const fill = area / quadArea;
  if (fill < 0.7) return no(`outline not filled (${fill.toFixed(2)})`);
  // Every interior angle must be plausible for a photographed rectangle.
  for (let i = 0; i < 4; i++) {
    const a = quad[(i + 3) % 4]!;
    const b = quad[i]!;
    const c = quad[(i + 1) % 4]!;
    const v1 = { x: a.x - b.x, y: a.y - b.y };
    const v2 = { x: c.x - b.x, y: c.y - b.y };
    const cos = (v1.x * v2.x + v1.y * v2.y) / (Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y));
    const deg = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
    if (deg < 50 || deg > 130) return no('implausible corner angle');
  }
  // Paper filling the frame: nothing to rectify.
  const margin = 0.03 * Math.max(w, h);
  const frame = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];
  if (quad.every((p, i) => Math.hypot(p.x - frame[i]!.x, p.y - frame[i]!.y) < margin)) return no('paper fills the frame');
  const confidence = Math.max(0, Math.min(1, (fill - 0.7) / 0.25)) * Math.min(1, hullArea / quadArea);
  return { quad: quad.map((p) => ({ x: p.x / factor, y: p.y / factor })), confidence: Math.round(confidence * 1000) / 1000 };
}

/**
 * Four corners from a convex outline whose corners may be clipped (shadow, vignette):
 * the outline is simplified to a few vertices, the four longest sides are kept in order
 * and extended, and neighbouring sides are intersected.
 */
export function fitQuad(hull: Point[]): Point[] | null {
  const poly = simplifyPolygon(hull, Math.min(hull.length, 12));
  if (poly.length < 4) return null;
  const n = poly.length;
  const dir = (i: number) => Math.atan2(poly[(i + 1) % n]!.y - poly[i]!.y, poly[(i + 1) % n]!.x - poly[i]!.x);
  const turn = (a: number, b: number) => Math.abs(((b - a + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
  // Start at a real corner so a side is never split across the wrap-around.
  let start = 0;
  let sharpest = -1;
  for (let i = 0; i < n; i++) {
    const t = turn(dir((i - 1 + n) % n), dir(i));
    if (t > sharpest) {
      sharpest = t;
      start = i;
    }
  }
  // Merge consecutive edges that keep roughly the same direction into one side.
  const sides: { a: Point; b: Point; len: number; order: number }[] = [];
  let k = 0;
  while (k < n) {
    const first = (start + k) % n;
    const d0 = dir(first);
    let last = first;
    k++;
    while (k < n && turn(d0, dir((start + k) % n)) < (15 * Math.PI) / 180) {
      last = (start + k) % n;
      k++;
    }
    const a = poly[first]!;
    const b = poly[(last + 1) % n]!;
    sides.push({ a, b, len: Math.hypot(b.x - a.x, b.y - a.y), order: sides.length });
  }
  if (sides.length < 4) return null;
  const four = [...sides].sort((x, y) => y.len - x.len).slice(0, 4).sort((x, y) => x.order - y.order);
  const corners: Point[] = [];
  for (let i = 0; i < 4; i++) {
    const e1 = four[i]!;
    const e2 = four[(i + 1) % 4]!;
    const p = intersect(e1.a, e1.b, e2.a, e2.b);
    if (!p) return null;
    corners.push(p);
  }
  return orderCorners(corners);
}

function intersect(a: Point, b: Point, c: Point, d: Point): Point | null {
  const den = (a.x - b.x) * (c.y - d.y) - (a.y - b.y) * (c.x - d.x);
  if (Math.abs(den) < 1e-9) return null;
  const t = ((a.x - c.x) * (c.y - d.y) - (a.y - c.y) * (c.x - d.x)) / den;
  return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
}

export interface TextHeightEstimate {
  /** Typical height of letters and digits, in pixels of the measured image. */
  height: number;
  /** Number of character-like components measured. */
  count: number;
}

/**
 * Median height of character-like ink components (8-connected) in a binary image
 * (0 = ink). Lines, boxes, specks and blobs are ignored. Null with fewer than 12 characters.
 */
export function estimateTextHeight(b: GrayImage): TextHeightEstimate | null {
  const { width: w, height: h } = b;
  const seen = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  const heights: number[] = [];
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || b.data[start] !== 0) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    seen[start] = 1;
    let x0 = w;
    let y0 = h;
    let x1 = 0;
    let y1 = 0;
    let area = 0;
    while (head < tail) {
      const p = queue[head++]!;
      area++;
      const x = p % w;
      const y = (p / w) | 0;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (!seen[q] && b.data[q] === 0) {
            seen[q] = 1;
            queue[tail++] = q;
          }
        }
      }
    }
    const cw = x1 - x0 + 1;
    const ch = y1 - y0 + 1;
    if (ch < 5 || ch > 0.25 * h || cw > 2.5 * ch || ch > 6 * cw + 2) continue;
    if (area < 0.12 * cw * ch) continue; // thin frames and rule crossings
    heights.push(ch);
  }
  if (heights.length < 12) return null;
  heights.sort((a, b2) => a - b2);
  return { height: heights[Math.floor(heights.length * 0.6)]!, count: heights.length };
}
