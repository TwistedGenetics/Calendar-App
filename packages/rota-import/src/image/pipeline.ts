// Rota photo preprocessing: RGBA pixels in, an OCR-ready greyscale or binary image
// out, plus a point map back to the source photo and a report of what was done.
//   1. greyscale (alpha composited on white)
//   2. paper detection and perspective rectification (optional, only when confident)
//   3. deskew by projection profile (optional, only when confident)
//   4. text-height measurement and scaling to a target text height
//   5. background flattening (uneven light, shadows, shaded cells) and contrast stretch
//   6. optional Sauvola binarisation with speck removal
// Pure TypeScript, browser-safe, deterministic.
import { err, ok } from '@synclife/contracts';
import type { Result } from '@synclife/contracts';
import { detectPaper, estimateSkew, estimateTextHeight } from './analysis';
import { boundedCopy, despeckle, flattenBackground, normaliseInk, removeRules, sauvola, stretchContrast } from './enhance';
import { distance, rotateToLevel, warpQuad, type Point, type PointMap } from './geometry';
import { checkDimensions, grayOf, resizeGray, type GrayImage, type RgbaImage } from './raster';
import { expired, imageError, type Deadline } from './limits';

export interface PreprocessOptions {
  /** Output: contrast-normalised greyscale (default) or binary (0/255). */
  output?: 'gray' | 'binary';
  /** Typical letter/digit height to scale to, in output pixels. Default 32. */
  targetTextHeight?: number;
  detectPaper?: boolean;
  deskew?: boolean;
  flatten?: boolean;
  /** Erase table rules before OCR. Default true. */
  removeRules?: boolean;
  /** Skew below this (degrees) is left alone. Default 0.2. */
  minSkew?: number;
  /** Upper bound for the output size. Default 16 megapixels. */
  maxOutputPixels?: number;
  /** Largest working image (larger inputs are reduced first). Default 24 megapixels. */
  maxWorkingPixels?: number;
  /** Stop with an `image_timeout` error when this deadline passes (checked between steps). */
  deadline?: Deadline;
}

export const DEFAULT_PREPROCESS: Required<PreprocessOptions> = {
  output: 'gray',
  targetTextHeight: 32,
  detectPaper: true,
  deskew: true,
  flatten: true,
  removeRules: true,
  minSkew: 0.2,
  maxOutputPixels: 16_000_000,
  maxWorkingPixels: 24_000_000,
  deadline: undefined as unknown as Deadline,
};

export interface PreprocessReport {
  sourceWidth: number;
  sourceHeight: number;
  width: number;
  height: number;
  /** Paper corners in source pixels when the photo was rectified. */
  paper: Point[] | null;
  paperConfidence: number;
  skewDegrees: number;
  skewConfidence: number;
  /** Measured text height before scaling (source-scale pixels), null when unknown. */
  textHeight: number | null;
  scale: number;
  steps: string[];
}

export interface PreprocessResult {
  image: GrayImage;
  report: PreprocessReport;
  /** Maps a point of the output image to the source photo (for showing evidence on the original). */
  toSource: PointMap;
}

const isRgba = (img: RgbaImage | GrayImage) => img.data.length === img.width * img.height * 4;

const late = () => imageError('image_timeout', 'Preparing the image took too long.');

export function preprocessRota(input: RgbaImage | GrayImage, options: PreprocessOptions = {}): Result<PreprocessResult> {
  const o = { ...DEFAULT_PREPROCESS, ...options };
  const deadline = options.deadline;
  if (expired(deadline)) return late();
  const dims = checkDimensions(input.width, input.height);
  if (!dims.ok) return dims;
  if (input.data.length !== input.width * input.height * (isRgba(input) ? 4 : 1)) return err('invalid', 'The decoded image is not valid.');
  const steps: string[] = [];
  let g: GrayImage = isRgba(input) ? grayOf(input as RgbaImage) : (input as GrayImage);
  const maps: PointMap[] = [];

  // Very large photos are reduced first so every later step has a bounded cost.
  const maxWork = Math.max(1_000_000, o.maxWorkingPixels);
  if (g.width * g.height > maxWork) {
    const f = Math.sqrt(maxWork / (g.width * g.height));
    g = resizeGray(g, g.width * f, g.height * f);
    const fx = input.width / g.width;
    const fy = input.height / g.height;
    maps.push((p) => ({ x: p.x * fx, y: p.y * fy }));
    steps.push(`reduced to ${g.width}x${g.height}`);
  }

  if (expired(deadline)) return late();
  let paper: Point[] | null = null;
  let paperConfidence = 0;
  if (o.detectPaper) {
    const found = detectPaper(g);
    if (found && found.confidence >= 0.3) {
      const [tl, tr, br, bl] = found.quad as [Point, Point, Point, Point];
      const width = Math.max(distance(tl, tr), distance(bl, br));
      const height = Math.max(distance(tl, bl), distance(tr, br));
      const warped = warpQuad(g, found.quad, width, height);
      if (warped) {
        const prev = maps.slice();
        paper = found.quad.map((p) => applyMaps(prev, p));
        paperConfidence = found.confidence;
        g = warped.image;
        maps.push(warped.toSource);
        steps.push('paper rectified');
      }
    }
  }

  if (expired(deadline)) return late();
  let skew = { angle: 0, confidence: 0 };
  if (o.deskew) {
    skew = estimateSkew(g);
    if (Math.abs(skew.angle) >= o.minSkew && skew.confidence >= 0.05) {
      const r = rotateToLevel(g, skew.angle);
      g = r.image;
      maps.push(r.toSource);
      steps.push(`deskewed ${skew.angle.toFixed(2)} degrees`);
    }
  }

  if (expired(deadline)) return late();
  // Text height on a bounded, binarised copy.
  const probe = boundedCopy(g, 2200);
  const probeFlat = stretchContrast(flattenBackground(probe.image, Math.max(6, Math.round(Math.max(probe.image.width, probe.image.height) / 80))));
  const probeBin = sauvola(probeFlat, Math.max(7, Math.round(Math.max(probe.image.width, probe.image.height) / 120)));
  const th = estimateTextHeight(probeBin);
  const textHeight = th ? th.height / probe.factor : null;
  let scale = textHeight ? o.targetTextHeight / textHeight : 1;
  scale = Math.max(0.35, Math.min(4, scale));
  if (g.width * g.height * scale * scale > o.maxOutputPixels) scale = Math.sqrt(o.maxOutputPixels / (g.width * g.height));
  if (Math.abs(scale - 1) < 0.08) scale = 1;
  const outText = (textHeight ?? o.targetTextHeight) * scale;

  if (expired(deadline)) return late();
  const scaleImage = (img: GrayImage) => {
    if (scale === 1) return img;
    const r = resizeGray(img, img.width * scale, img.height * scale);
    return r;
  };
  const radius = Math.max(4, Math.round(outText * 0.6));
  let out: GrayImage;
  if (scale < 1) {
    out = scaleImage(g);
    if (o.flatten) out = flattenBackground(out, radius);
  } else {
    out = o.flatten ? flattenBackground(g, radius / scale) : g;
    out = scaleImage(out);
  }
  if (scale !== 1) {
    const fx = g.width / out.width;
    const fy = g.height / out.height;
    maps.push((p) => ({ x: p.x * fx, y: p.y * fy }));
    steps.push(`scaled x${scale.toFixed(2)}`);
  }
  if (o.flatten) steps.push('background flattened');
  if (expired(deadline)) return late();
  out = o.flatten ? normaliseInk(out) : stretchContrast(out);
  if (o.removeRules) {
    const r = removeRules(out, outText);
    if (r.erased) {
      out = r.image;
      steps.push('table rules removed');
    }
  }
  if (expired(deadline)) return late();
  if (o.output === 'binary') {
    out = despeckle(sauvola(out, Math.max(7, Math.round(outText)), 0.25));
    steps.push('binarised');
  }

  const chain = maps.slice();
  return ok({
    image: out,
    toSource: (p) => applyMaps(chain, p),
    report: {
      sourceWidth: input.width,
      sourceHeight: input.height,
      width: out.width,
      height: out.height,
      paper,
      paperConfidence,
      skewDegrees: skew.angle,
      skewConfidence: skew.confidence,
      textHeight: textHeight === null ? null : Math.round(textHeight * 10) / 10,
      scale: Math.round(scale * 1000) / 1000,
      steps,
    },
  });
}

/** Applies point maps from the last transform back to the first. */
function applyMaps(maps: PointMap[], p: Point): Point {
  let q = p;
  for (let i = maps.length - 1; i >= 0; i--) q = maps[i]!(q);
  return q;
}
