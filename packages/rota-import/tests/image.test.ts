// Image pipeline on synthetic pixel buffers (no browser, no OCR): skew, paper outline,
// lighting, table rules, text height, codecs and the safety limits on untrusted images.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import {
  analysePaper,
  checkImageHeader,
  detectPaper,
  encodePng,
  estimateSkew,
  estimateTextHeight,
  flattenBackground,
  imageDimensions,
  normaliseInk,
  preprocessRota,
  removeRules,
  rotateToLevel,
  sauvola,
  validateRgba,
  warpQuad,
  type GrayImage,
  type Point,
} from '../src/image/index';
import { decodePng } from '../src/node/png';

/** Deterministic PRNG. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

/** White page with rows of "characters" (small dark blocks) and table rules, 1 = text height 14 px. */
function syntheticPage(w = 900, h = 500, opts: { rules?: boolean } = {}): GrayImage {
  const g: GrayImage = { width: w, height: h, data: new Uint8Array(w * h).fill(235) };
  const r = rng(7);
  for (let row = 0; row < 10; row++) {
    const y = 40 + row * 40;
    for (let x = 60; x < w - 60; x += 14) {
      if (r() < 0.25) continue;
      const cw = 6 + Math.floor(r() * 4);
      for (let yy = y; yy < y + 14; yy++) for (let xx = x; xx < x + cw; xx++) if ((xx + yy) % 5) g.data[yy * w + xx] = 30;
    }
    if (opts.rules) for (let x = 40; x < w - 40; x++) g.data[(y + 22) * w + x] = 120;
  }
  if (opts.rules) for (let x = 40; x < w - 40; x += 120) for (let y = 30; y < 440; y++) g.data[y * w + x] = 120;
  return g;
}

const mean = (g: GrayImage, x0: number, y0: number, x1: number, y1: number) => {
  let s = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) (s += g.data[y * g.width + x]!), n++;
  return s / n;
};

test('estimateSkew recovers the slope of text lines in both directions', () => {
  const page = syntheticPage();
  for (const angle of [-6, -2.5, 0, 1.5, 4]) {
    // rotateToLevel(page, -angle) tilts level text by +angle.
    const tilted = rotateToLevel(page, -angle, 235).image;
    const est = estimateSkew(tilted);
    assert.ok(Math.abs(est.angle - angle) <= 0.3, `angle ${angle}: estimated ${est.angle}`);
    assert.ok(est.confidence > 0.1);
  }
});

test('detectPaper finds a tilted sheet on a dark desk; warpQuad rectifies it', () => {
  const W = 800;
  const H = 600;
  const g: GrayImage = { width: W, height: H, data: new Uint8Array(W * H).fill(60) };
  const quad: Point[] = [
    { x: 120, y: 90 },
    { x: 690, y: 130 },
    { x: 650, y: 520 },
    { x: 90, y: 470 },
  ];
  const inside = (x: number, y: number) => {
    for (let i = 0; i < 4; i++) {
      const a = quad[i]!;
      const b = quad[(i + 1) % 4]!;
      if ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) < 0) return false;
    }
    return true;
  };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (inside(x, y)) g.data[y * W + x] = 225 - Math.round((x / W) * 40); // lighting gradient
  const found = detectPaper(g);
  assert.ok(found, JSON.stringify(analysePaper(g)));
  found.quad.forEach((p, i) => assert.ok(Math.hypot(p.x - quad[i]!.x, p.y - quad[i]!.y) < 8, `corner ${i}: ${JSON.stringify(p)}`));
  const warped = warpQuad(g, found.quad, 560, 400)!;
  assert.ok(mean(warped.image, 20, 20, 540, 380) > 190, 'the rectified image is all paper');
  const corner = warped.toSource({ x: 0, y: 0 });
  assert.ok(Math.hypot(corner.x - quad[0]!.x, corner.y - quad[0]!.y) < 8);
  // A plain page that fills the frame is left alone.
  assert.equal(detectPaper(syntheticPage()), null);
});

test('flattenBackground removes shadows and gradients but keeps ink', () => {
  const page = syntheticPage();
  const shaded: GrayImage = { ...page, data: page.data.slice() };
  for (let y = 0; y < page.height; y++) {
    for (let x = 0; x < page.width; x++) {
      let f = 1 - 0.4 * (x / page.width); // gradient
      if (x > 500 && x < 700) f *= 0.55; // shadow band
      shaded.data[y * page.width + x] = Math.round(page.data[y * page.width + x]! * f);
    }
  }
  const flat = normaliseInk(flattenBackground(shaded, 10));
  const paperLeft = mean(flat, 10, 10, 50, 30);
  const paperShadow = mean(flat, 560, 12, 640, 30);
  assert.ok(paperLeft > 240 && paperShadow > 240, `paper ${paperLeft} / ${paperShadow}`);
  // Ink in the shadow is still dark.
  let darkest = 255;
  for (let x = 560; x < 640; x++) darkest = Math.min(darkest, flat.data[(40 + 5) * page.width + x]!);
  assert.ok(darkest < 80, `ink ${darkest}`);
});

test('removeRules erases long horizontal and vertical rules and keeps characters', () => {
  const page = syntheticPage(900, 500, { rules: true });
  const { image, erased } = removeRules(page, 14);
  assert.ok(erased > 1000);
  assert.ok(mean(image, 100, 62, 800, 63) > 225, 'horizontal rule removed');
  assert.ok(mean(image, 160, 300, 161, 420) > 200, 'vertical rule removed');
  const inkBefore = page.data.filter((v) => v < 60).length;
  const inkAfter = image.data.filter((v) => v < 60).length;
  assert.ok(inkAfter > 0.9 * inkBefore, `characters kept (${inkAfter}/${inkBefore})`);
});

test('estimateTextHeight measures character height on a binarised page', () => {
  const est = estimateTextHeight(sauvola(syntheticPage(), 14));
  assert.ok(est && Math.abs(est.height - 14) <= 2, JSON.stringify(est));
});

test('preprocessRota: levels, scales to the target text height and maps points back to the source', () => {
  const tilted = rotateToLevel(syntheticPage(), -3, 235).image;
  const r = preprocessRota(tilted, { targetTextHeight: 28 });
  assert.ok(r.ok);
  const rep = r.value.report;
  assert.ok(Math.abs(rep.skewDegrees - 3) <= 0.3, JSON.stringify(rep));
  assert.ok(rep.textHeight && Math.abs(rep.textHeight - 14) <= 3);
  assert.ok(Math.abs(rep.scale - 2) < 0.4, `scale ${rep.scale}`);
  assert.ok(rep.steps.some((s) => s.startsWith('deskewed')));
  const back = r.value.toSource({ x: r.value.image.width / 2, y: r.value.image.height / 2 });
  assert.ok(Math.abs(back.x - tilted.width / 2) < 3 && Math.abs(back.y - tilted.height / 2) < 3);
  assert.equal(preprocessRota(tilted, { output: 'binary' }).ok, true);
});

test('encodePng writes valid PNGs (grey and RGBA) that round-trip', () => {
  const g = syntheticPage(97, 41);
  const png = encodePng(g);
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const back = decodePng(png);
  assert.ok(back.ok);
  for (let i = 0; i < g.data.length; i++) assert.equal(back.value.data[i * 4], g.data[i]);
  const rgba = { width: 8, height: 8, data: new Uint8ClampedArray(Array.from({ length: 256 }, (_, i) => (i * 37) % 256)) };
  const back2 = decodePng(encodePng(rgba));
  assert.ok(back2.ok);
  assert.deepEqual([...back2.value.data], [...rgba.data]);
  // The zlib stream is standard (Node's inflate accepts it).
  const idatStart = 8 + 12 + 13 + 8;
  const len = (png[idatStart - 8]! << 24) | (png[idatStart - 7]! << 16) | (png[idatStart - 6]! << 8) | png[idatStart - 5]!;
  assert.equal(inflateSync(png.subarray(idatStart, idatStart + len)).length, (97 + 1) * 41);
});

test('untrusted images: header sizes are checked before decoding; malformed data is a typed error', () => {
  const png = encodePng(syntheticPage(64, 32));
  assert.deepEqual(imageDimensions(png, 'image/png'), { width: 64, height: 32 });
  // A PNG header claiming 60000 x 60000 pixels (a decompression bomb) is refused up front.
  const bomb = png.slice();
  bomb.set([0, 0, 0xea, 0x60, 0, 0, 0xea, 0x60], 16);
  const refused = checkImageHeader(bomb, 'image/png');
  assert.ok(!refused.ok && /too large/.test(refused.error.message));
  assert.ok(!decodePng(bomb).ok);
  // Truncated and garbage files.
  assert.ok(!decodePng(png.subarray(0, 40)).ok);
  assert.ok(!checkImageHeader(new Uint8Array([0xff, 0xd8, 0xff, 0, 1, 2]), 'image/jpeg').ok);
  // A minimal JPEG SOF header is read.
  const sof = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0x01, 0x2c, 0x01, 0x90, 1, 1, 0x11, 0]);
  assert.deepEqual(imageDimensions(sof, 'image/jpeg'), { width: 400, height: 300 });
  // Decoded pixel buffers are validated too.
  assert.ok(!validateRgba({ width: 10, height: 10, data: new Uint8Array(12) }).ok);
  assert.ok(!validateRgba({ width: 4, height: 4, data: new Uint8Array(64) }).ok, 'too small to be a rota');
  assert.ok(!preprocessRota({ width: 100, height: 100, data: new Uint8Array(10) }).ok);
});
