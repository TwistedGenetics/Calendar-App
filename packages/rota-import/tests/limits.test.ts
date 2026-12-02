// Budgets for untrusted images in the in-app path: header sizes are checked before any
// decoding (PNG, JPEG, WebP, TIFF), the canvas decoder scales large photos down inside the
// browser and refuses decodes that disagree with the header or take too long, and
// preprocessing stops at its deadline. Every refusal is a typed `invalid` error with a
// stable reason, and no refused image ever reaches the OCR engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { OcrDocument } from '@synclife/contracts';
import { TWO_WEEK, SAM_TEMPLATE, doc } from '../fixtures/rotas';
import { checkImageHeader, createCanvasImageDecoder, encodePng, imageDimensions, preprocessRota, type ImageDecoder } from '../src/image/index';
import { createRotaAdapter, type OcrEngine } from '../src/index';
import { SAM_CTX, sequentialIds } from './helpers/setup';

const blankPng = (w: number, h: number) => encodePng({ width: w, height: h, data: new Uint8Array(w * h).fill(250) });
/** The same PNG with its IHDR claiming another size (a decompression-bomb header). */
function withPngSize(png: Uint8Array, w: number, h: number): Uint8Array {
  const out = png.slice();
  const v = new DataView(out.buffer);
  v.setUint32(16, w);
  v.setUint32(20, h);
  return out;
}
function tiff(w: number, h: number, littleEndian: boolean, longs = true): Uint8Array {
  const b = new Uint8Array(8 + 2 + 2 * 12 + 4);
  const v = new DataView(b.buffer);
  b.set(littleEndian ? [0x49, 0x49, 0x2a, 0x00] : [0x4d, 0x4d, 0x00, 0x2a]);
  v.setUint32(4, 8, littleEndian);
  v.setUint16(8, 2, littleEndian);
  const entry = (i: number, tag: number, value: number) => {
    const o = 10 + i * 12;
    v.setUint16(o, tag, littleEndian);
    v.setUint16(o + 2, longs ? 4 : 3, littleEndian);
    v.setUint32(o + 4, 1, littleEndian);
    if (longs) v.setUint32(o + 8, value, littleEndian);
    else v.setUint16(o + 8, value, littleEndian);
  };
  entry(0, 256, w);
  entry(1, 257, h);
  return b;
}
const jpegSof = (w: number, h: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc2, 0, 11, 8, h >> 8, h & 0xff, w >> 8, w & 0xff, 1, 1, 0x11, 0]);

test('header budgets: bombs, tiny images and unreadable headers are refused before decoding, with reasons', () => {
  const reason = (r: ReturnType<typeof checkImageHeader>) => (r.ok ? 'ok' : r.error.reason);
  assert.equal(reason(checkImageHeader(withPngSize(blankPng(32, 32), 60_000, 60_000), 'image/png')), 'image_too_large');
  assert.equal(reason(checkImageHeader(withPngSize(blankPng(32, 32), 25_000, 100), 'image/png')), 'image_too_large', 'side limit');
  assert.equal(reason(checkImageHeader(blankPng(4, 4), 'image/png')), 'image_too_small');
  assert.equal(reason(checkImageHeader(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), 'image/png')), 'image_unreadable');
  assert.equal(reason(checkImageHeader(jpegSof(9000, 9000), 'image/jpeg')), 'image_too_large', 'progressive JPEG SOF2');
  assert.equal(reason(checkImageHeader(jpegSof(4000, 3000), 'image/jpeg')), 'ok');
  for (const le of [true, false]) {
    assert.deepEqual(imageDimensions(tiff(4000, 3000, le), 'image/tiff'), { width: 4000, height: 3000 });
    assert.deepEqual(imageDimensions(tiff(400, 300, le, false), 'image/tiff'), { width: 400, height: 300 });
    assert.equal(reason(checkImageHeader(tiff(70_000, 70_000, le), 'image/tiff')), 'image_too_large', 'TIFF is no longer waved through');
  }
  assert.equal(reason(checkImageHeader(new Uint8Array([0x49, 0x49, 0x2a, 0, 0xff, 0xff, 0, 0]), 'image/tiff')), 'image_unreadable');
  // Budgets are configurable.
  assert.equal(reason(checkImageHeader(blankPng(200, 200), 'image/png', { maxInputPixels: 10_000, maxSide: 20_000 })), 'image_too_large');
});

interface FakeBitmap {
  width: number;
  height: number;
  closed: boolean;
  close(): void;
}

/** Installs fake createImageBitmap/OffscreenCanvas globals for the duration of `fn`. */
async function withFakeCanvas<T>(behaviour: { decode: (opts: Record<string, unknown> | undefined, source: unknown) => Promise<FakeBitmap> }, fn: (calls: Record<string, unknown>[]) => Promise<T>): Promise<T> {
  const g = globalThis as Record<string, unknown>;
  const saved = { createImageBitmap: g.createImageBitmap, OffscreenCanvas: g.OffscreenCanvas };
  const calls: Record<string, unknown>[] = [];
  g.createImageBitmap = (source: unknown, opts?: Record<string, unknown>) => {
    calls.push(opts ?? {});
    return behaviour.decode(opts, source);
  };
  g.OffscreenCanvas = class {
    constructor(
      public width: number,
      public height: number,
    ) {}
    getContext() {
      return {
        drawImage: () => undefined,
        getImageData: (_x: number, _y: number, w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(255) }),
      };
    }
  };
  try {
    return await fn(calls);
  } finally {
    g.createImageBitmap = saved.createImageBitmap;
    g.OffscreenCanvas = saved.OffscreenCanvas;
  }
}
const bitmap = (width: number, height: number): FakeBitmap => ({ width, height, closed: false, close() { this.closed = true; } });

test('canvas decoder: a photo above the pixel budget is scaled down by the browser before pixels are read', async () => {
  const png = withPngSize(blankPng(32, 32), 6000, 4000);
  const made: FakeBitmap[] = [];
  await withFakeCanvas(
    {
      decode: async (opts) => {
        const b = opts && 'resizeWidth' in opts ? bitmap(opts.resizeWidth as number, opts.resizeHeight as number) : bitmap(6000, 4000);
        made.push(b);
        return b;
      },
    },
    async (calls) => {
      const r = await createCanvasImageDecoder().decode(png, 'image/png', { maxPixels: 4_000_000 });
      assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
      assert.ok(r.value.width * r.value.height <= 4_000_000, `${r.value.width}x${r.value.height}`);
      assert.ok(Math.abs(r.value.width / r.value.height - 1.5) < 0.01, 'aspect kept');
      assert.deepEqual(calls[0], { imageOrientation: 'from-image' });
      assert.equal(calls[1]!.resizeQuality, 'high');
      assert.ok(made.every((b) => b.closed), 'every bitmap is released');
    },
  );
});

test('canvas decoder: refused before decoding when the header is too large; a disagreeing decode is refused', async () => {
  await withFakeCanvas({ decode: async () => bitmap(64, 64) }, async (calls) => {
    const bomb = await createCanvasImageDecoder().decode(withPngSize(blankPng(32, 32), 50_000, 50_000), 'image/png');
    assert.ok(!bomb.ok && bomb.error.reason === 'image_too_large');
    assert.equal(calls.length, 0, 'the browser was never asked to decode it');
    const mismatch = await createCanvasImageDecoder().decode(blankPng(40, 20), 'image/png');
    assert.ok(!mismatch.ok && mismatch.error.reason === 'image_unreadable' && /header/.test(mismatch.error.message));
  });
  // EXIF orientation may swap the sides: that is not a mismatch.
  await withFakeCanvas({ decode: async () => bitmap(20, 40) }, async () => {
    const rotated = await createCanvasImageDecoder().decode(blankPng(40, 20), 'image/png');
    assert.ok(rotated.ok && rotated.value.width === 20 && rotated.value.height === 40);
  });
});

test('canvas decoder: a decode that overruns its time budget is abandoned and its bitmap released', async () => {
  let late: FakeBitmap | null = null;
  await withFakeCanvas(
    {
      decode: () =>
        new Promise((resolve) =>
          setTimeout(() => {
            late = bitmap(40, 20);
            resolve(late);
          }, 80),
        ),
    },
    async () => {
      const r = await createCanvasImageDecoder().decode(blankPng(40, 20), 'image/png', { timeoutMs: 20 });
      assert.ok(!r.ok && r.error.reason === 'image_timeout');
      await new Promise((res) => setTimeout(res, 120));
      assert.ok(late && (late as FakeBitmap).closed, 'the late bitmap was closed');
    },
  );
});

test('preprocessing stops at its deadline with image_timeout', () => {
  const img = { width: 400, height: 300, data: new Uint8Array(400 * 300).fill(240) };
  const past = preprocessRota(img, { deadline: { at: 0, now: () => 1 } });
  assert.ok(!past.ok && past.error.reason === 'image_timeout');
  // A clock that runs out part-way through.
  let t = 0;
  const midway = preprocessRota(img, { deadline: { at: 3, now: () => t++ } });
  assert.ok(!midway.ok && midway.error.reason === 'image_timeout');
  assert.ok(preprocessRota(img, { deadline: { at: Number.MAX_SAFE_INTEGER, now: () => 0 } }).ok);
});

test('extract: budgets are enforced before the decoder and the engine; reasons reach the caller', async () => {
  let engineCalls = 0;
  let decodeCalls = 0;
  const engine: OcrEngine = { name: 'fake', recognize: async () => (engineCalls++, { ok: true, value: doc(TWO_WEEK) as OcrDocument }) };
  const decoder: ImageDecoder = { name: 'spy', decode: async () => (decodeCalls++, { ok: true, value: { width: 64, height: 32, data: new Uint8ClampedArray(64 * 32 * 4).fill(255) } }) };
  const run = (bytes: Uint8Array, options: Parameters<typeof createRotaAdapter>[0]) => createRotaAdapter({ newId: sequentialIds(), ocrEngine: engine, ...options }).extract({ kind: 'image', name: 'x.png', mimeType: 'image/png', bytes }, SAM_TEMPLATE, SAM_CTX);

  const bomb = withPngSize(blankPng(32, 32), 40_000, 40_000);
  for (const imageDecoder of [undefined, decoder]) {
    const r = await run(bomb, imageDecoder ? { imageDecoder } : {});
    assert.ok(!r.ok && r.error.reason === 'image_too_large', 'refused on the raw path and the decoder path');
  }
  const tight = await run(blankPng(300, 300), { imageDecoder: decoder, limits: { maxInputPixels: 50_000 } });
  assert.ok(!tight.ok && tight.error.reason === 'image_too_large');
  assert.deepEqual([decodeCalls, engineCalls], [0, 0], 'nothing was decoded or recognised');

  // A decoder that hands back more than the hard budget is refused.
  const greedy: ImageDecoder = { name: 'greedy', decode: async () => ({ ok: true, value: { width: 5000, height: 5000, data: new Uint8ClampedArray(4) } }) };
  const big = await run(blankPng(64, 32), { imageDecoder: greedy, limits: { maxInputPixels: 1_000_000 } });
  assert.ok(!big.ok && big.error.reason === 'image_too_large');
  // Decoder errors keep their reason; a throwing decoder is image_unreadable.
  const slow: ImageDecoder = { name: 'slow', decode: async () => ({ ok: false, error: { code: 'invalid', message: 'The image took too long to open.', reason: 'image_timeout' } }) };
  const s = await run(blankPng(64, 32), { imageDecoder: slow });
  assert.ok(!s.ok && s.error.reason === 'image_timeout');
  const throwing: ImageDecoder = { name: 'boom', decode: async () => { throw new Error('codec crash'); } };
  const th = await run(blankPng(64, 32), { imageDecoder: throwing });
  assert.ok(!th.ok && th.error.reason === 'image_unreadable' && !th.error.message.includes('crash'));
  // The preparation deadline covers decoding too.
  let t = 0;
  const late = await (await import('../src/extract')).extractDetailed({ kind: 'image', name: 'x.png', mimeType: 'image/png', bytes: blankPng(64, 32) }, SAM_TEMPLATE, SAM_CTX, {
    newId: sequentialIds(),
    ocrEngine: engine,
    imageDecoder: decoder,
    clock: () => (t += 10),
    limits: { prepareTimeoutMs: 15 },
  });
  assert.ok(!late.ok && late.error.reason === 'image_timeout');
  assert.equal(engineCalls, 0, 'no refused image ever reached the engine');
  // 'auto' without a browser decoder sends the image as it is.
  const auto = await run(blankPng(64, 32), { imageDecoder: 'auto' });
  assert.ok(auto.ok);
  assert.equal(engineCalls, 1);
});
