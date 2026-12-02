// Contrast and binarisation for photographed paper: background flattening (uneven
// lighting, soft shadows, shaded cells), percentile contrast stretch, Sauvola adaptive
// thresholding, Otsu's global threshold and a speck filter. Pure TypeScript.
import { boxBlur, histogram, integralImages, integralRect, percentile, resizeGray, type GrayImage } from './raster';

/**
 * Estimates the paper brightness around every pixel with a grey morphological closing
 * (max filter then min filter over a (2r+1)^2 window): ink strokes and rules narrower
 * than the window disappear, while wide changes such as shadows, gradients and shaded
 * cells are kept. Dividing by that estimate gives white paper (about 255) everywhere
 * and keeps ink contrast. `radius` should exceed half the stroke width of the text;
 * about half the text height works well.
 */
export function flattenBackground(g: GrayImage, radius: number): GrayImage {
  const r = Math.max(2, Math.round(radius));
  const smooth = boxBlur(g, 1);
  const closed = morph(morph(smooth, r, true), r, false);
  const bg = boxBlur(closed, Math.max(1, Math.round(r / 2)));
  const out = new Uint8Array(g.width * g.height);
  for (let i = 0; i < out.length; i++) {
    const v = (g.data[i]! * 255) / Math.max(24, bg.data[i]!);
    out[i] = v > 255 ? 255 : v;
  }
  return { width: g.width, height: g.height, data: out };
}

/** Separable square max (dilate) or min (erode) filter, O(1) per pixel (monotonic deque). */
export function morph(g: GrayImage, r: number, max: boolean): GrayImage {
  return morph1d(morph1d(g, r, max, true), r, max, false);
}

/** One-dimensional max/min filter along rows (`horizontal`) or columns, window 2r+1. */
export function morph1d(g: GrayImage, r: number, max: boolean, horizontal: boolean): GrayImage {
  const { width: w, height: h } = g;
  const out = new Uint8Array(w * h);
  const [n, lines, step, lineStep] = horizontal ? [w, h, 1, w] : [h, w, w, 1];
  const deque = new Int32Array(n);
  const src = g.data;
  for (let l = 0; l < lines; l++) {
    const base = l * lineStep;
    let head = 0;
    let tail = 0;
    let next = 0;
    for (let i = 0; i < n; i++) {
      const hi = Math.min(n - 1, i + r);
      while (next <= hi) {
        const v = src[base + next * step]!;
        while (tail > head && (max ? src[base + deque[tail - 1]! * step]! <= v : src[base + deque[tail - 1]! * step]! >= v)) tail--;
        deque[tail++] = next++;
      }
      while (deque[head]! < i - r) head++;
      out[base + i * step] = src[base + deque[head]! * step]!;
    }
  }
  return { width: w, height: h, data: out };
}

/** One-dimensional mean filter along rows or columns, window 2r+1 (clamped). */
export function blur1d(g: GrayImage, r: number, horizontal: boolean): GrayImage {
  const { width: w, height: h } = g;
  const out = new Uint8Array(w * h);
  const [n, lines, step, lineStep] = horizontal ? [w, h, 1, w] : [h, w, w, 1];
  for (let l = 0; l < lines; l++) {
    const base = l * lineStep;
    let sum = 0;
    let lo = 0;
    let hi = -1;
    for (let i = 0; i < n; i++) {
      const want = Math.min(n - 1, i + r);
      while (hi < want) sum += g.data[base + ++hi * step]!;
      while (lo < i - r) sum -= g.data[base + lo++ * step]!;
      out[base + i * step] = sum / (hi - lo + 1);
    }
  }
  return { width: w, height: h, data: out };
}

/** Grey dilation (max filter) with a (2r+1)^2 window. */
export function dilate(g: GrayImage, r: number): GrayImage {
  const out = new Uint8Array(g.data.length);
  for (let y = 0; y < g.height; y++) {
    for (let x = 0; x < g.width; x++) {
      let max = 0;
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= g.height) continue;
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= g.width) continue;
          const v = g.data[yy * g.width + xx]!;
          if (v > max) max = v;
        }
      }
      out[y * g.width + x] = max;
    }
  }
  return { width: g.width, height: g.height, data: out };
}

/** Linear stretch so the `low` and `high` percentiles map to 0 and 255. */
export function stretchContrast(g: GrayImage, low = 0.005, high = 0.99): GrayImage {
  const hist = histogram(g);
  const lo = percentile(hist, g.data.length, low);
  let hi = percentile(hist, g.data.length, high);
  if (hi - lo < 16) hi = Math.min(255, lo + 16);
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) lut[v] = Math.max(0, Math.min(255, Math.round(((v - lo) * 255) / (hi - lo))));
  const out = new Uint8Array(g.data.length);
  for (let i = 0; i < out.length; i++) out[i] = lut[g.data[i]!]!;
  return { width: g.width, height: g.height, data: out };
}

/** Otsu's threshold (0..255) maximising between-class variance. */
export function otsuThreshold(g: GrayImage): number {
  const hist = histogram(g);
  const total = g.data.length;
  let sumAll = 0;
  for (let v = 0; v < 256; v++) sumAll += v * hist[v]!;
  let wB = 0;
  let sumB = 0;
  let best = 0;
  let threshold = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]!;
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t]!;
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  return threshold;
}

/**
 * Sauvola adaptive threshold: a pixel is ink when it is darker than
 * mean * (1 + k * (std / 128 - 1)) over a (2r+1)^2 window. Output is 0 (ink) or 255.
 */
export function sauvola(g: GrayImage, r: number, k = 0.25): GrayImage {
  const { width: w, height: h } = g;
  const { sum, sq, stride } = integralImages(g, true);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w, x + r + 1);
      const n = (x1 - x0) * (y1 - y0);
      const m = integralRect(sum, stride, x0, y0, x1, y1) / n;
      const variance = Math.max(0, integralRect(sq!, stride, x0, y0, x1, y1) / n - m * m);
      const t = m * (1 + k * (Math.sqrt(variance) / 128 - 1));
      out[y * w + x] = g.data[y * w + x]! <= t ? 0 : 255;
    }
  }
  return { width: w, height: h, data: out };
}

/** Removes isolated ink pixels (no more than one inked 8-neighbour): sensor noise and dust. */
export function despeckle(b: GrayImage): GrayImage {
  const { width: w, height: h } = b;
  const out = b.data.slice();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (b.data[y * w + x] !== 0) continue;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if ((dx || dy) && xx >= 0 && xx < w && b.data[yy * w + xx] === 0) n++;
        }
      }
      if (n <= 1) out[y * w + x] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

/** Mean of the whole image (0..255). */
export function meanOf(g: GrayImage): number {
  let s = 0;
  for (let i = 0; i < g.data.length; i++) s += g.data[i]!;
  return s / Math.max(1, g.data.length);
}

/** Downscale so the longer side is at most `maxSide` (returns the factor applied). */
export function boundedCopy(g: GrayImage, maxSide: number): { image: GrayImage; factor: number } {
  const side = Math.max(g.width, g.height);
  if (side <= maxSide) return { image: g, factor: 1 };
  const f = maxSide / side;
  return { image: resizeGray(g, g.width * f, g.height * f), factor: f };
}

/**
 * Erases table rules. Long dark horizontal and vertical structures are found by a grey
 * opening of the ink darkness with line-shaped windows (at least `4 x textHeight`
 * horizontally and `3 x textHeight` vertically; letters are shorter, so they are not
 * found) after a light smoothing along the line. Their darkness is then added back, so
 * the rule turns white while ink crossing it stays visible. Grid lines otherwise make
 * OCR engines read a table column by column or glue border fragments to the text.
 */
export function removeRules(g: GrayImage, textHeight: number): { image: GrayImage; erased: number } {
  const { width: w, height: h } = g;
  const lenH = Math.max(Math.round(4 * textHeight), Math.round(w / 40));
  const lenV = Math.max(Math.round(3 * textHeight), Math.round(h / 30));
  const invert = (x: GrayImage): GrayImage => ({ width: x.width, height: x.height, data: x.data.map((v) => 255 - v) });
  const line = (horizontal: boolean, len: number) => {
    const d = invert(blur1d(g, 2, horizontal));
    const r = Math.max(1, Math.floor(len / 2));
    const opened = morph1d(morph1d(d, r, false, horizontal), r, true, horizontal);
    // Cover the rule's anti-aliased edges across its thickness.
    return morph1d(opened, 1, true, !horizontal);
  };
  const lh = line(true, lenH);
  const lv = line(false, lenV);
  const out = new Uint8Array(w * h);
  let erased = 0;
  for (let i = 0; i < out.length; i++) {
    const dark = Math.max(lh.data[i]!, lv.data[i]!);
    if (dark >= 24) {
      erased++;
      const v = g.data[i]! + dark;
      out[i] = v > 255 ? 255 : v;
    } else out[i] = g.data[i]!;
  }
  return { image: { width: w, height: h, data: out }, erased };
}

/**
 * Contrast normalisation for flattened paper: the paper level (median) and its noise
 * (median absolute deviation) set the white point, so sensor noise and paper texture
 * become plain white; the darkest 0.5% set the black point.
 */
export function normaliseInk(g: GrayImage): GrayImage {
  const hist = histogram(g);
  const n = g.data.length;
  const paper = percentile(hist, n, 0.5);
  const dev = new Uint32Array(256);
  for (let v = 0; v < 256; v++) dev[Math.abs(v - paper)]! += hist[v]!;
  const mad = percentile(dev, n, 0.5);
  const white = Math.max(96, Math.min(paper - 1, paper - Math.max(4, 3 * 1.4826 * mad)));
  const black = Math.min(percentile(hist, n, 0.005), white - 32);
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) lut[v] = Math.max(0, Math.min(255, Math.round(((v - black) * 255) / (white - black))));
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = lut[g.data[i]!]!;
  return { width: g.width, height: g.height, data: out };
}
