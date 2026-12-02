// The visual regression comparator (scripts/visual-lib.mjs): PNG round trip,
// threshold semantics and diff output. The browser capture itself runs in e2e.
import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error - plain ES module script without type declarations
import { CHANNEL_THRESHOLD, MAX_DIFF_RATIO, comparePng, decodePng, encodePng } from '../../scripts/visual-lib.mjs';

function image(width: number, height: number, paint: (x: number, y: number) => [number, number, number]) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [r, g, b] = paint(x, y);
      data.set([r, g, b, 255], (y * width + x) * 4);
    }
  return { width, height, data };
}

const base = image(200, 100, (x, y) => [16 + (x % 7), 22 + (y % 5), 34]);

test('PNG encode/decode round trip is lossless', () => {
  const decoded = decodePng(encodePng(base));
  assert.equal(decoded.width, 200);
  assert.equal(decoded.height, 100);
  assert.deepEqual(Buffer.from(decoded.data), Buffer.from(base.data));
});

test('identical images and sub-threshold noise pass with zero differing pixels', () => {
  const same = comparePng(encodePng(base), encodePng(base));
  assert.equal(same.pass, true);
  assert.equal(same.diffPixels, 0);
  assert.equal(same.diffImage, null);
  const noisy = image(200, 100, (x, y) => [16 + (x % 7) + CHANNEL_THRESHOLD, 22 + (y % 5), 34]);
  const r = comparePng(encodePng(noisy), encodePng(base));
  assert.equal(r.diffPixels, 0, 'a delta equal to the threshold is not a difference');
  assert.equal(r.maxDelta, CHANNEL_THRESHOLD);
});

test('a changed region above the ratio fails and produces a diff image of the same size', () => {
  const allowed = Math.floor(200 * 100 * MAX_DIFF_RATIO);
  const changed = image(200, 100, (x, y) => (x < 20 && y < 20 ? [255, 255, 255] : [16 + (x % 7), 22 + (y % 5), 34]));
  const r = comparePng(encodePng(changed), encodePng(base));
  assert.equal(r.diffPixels, 400);
  assert.ok(r.diffPixels > allowed);
  assert.equal(r.pass, false);
  const diff = decodePng(r.diffImage);
  assert.deepEqual([diff.width, diff.height], [200, 100]);
  assert.deepEqual([...diff.data.slice(0, 4)], [255, 0, 255, 255], 'differing pixels are magenta');
});

test('different sizes never pass', () => {
  const small = image(100, 100, () => [0, 0, 0]);
  const r = comparePng(encodePng(small), encodePng(base));
  assert.equal(r.pass, false);
  assert.equal(r.sizeMismatch, true);
});
