// On-device OCR mapping and engines, with fake Vision / ML Kit / Filesystem
// plugins. Images are synthetic header-only byte strings; no real rota data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { OcrDocument, Result } from '@synclife/contracts';
import { createMobileOcrEngine } from '../src/mobile-platform';
import {
  bytesToBase64,
  cleanWordText,
  createCapacitorScratchFiles,
  createMlKitOcrEngine,
  createNativeOcrEngine,
  createVisionOcrEngine,
  DEFAULT_UNREPORTED_CONFIDENCE,
  mapMlKitResult,
  mapVisionResult,
  MAX_WORD_LENGTH,
  readImageSize,
  sniffOcrImageType,
  splitLineProportionally,
  visionRectToPixels,
  type MlKitTextRecognitionPlugin,
  type OcrScratchFiles,
  type VisionTextRecognitionPlugin,
  type VisionTextResult,
} from '../src/ocr';

// ------------------------------------------------------------- synthetic images
const bytes = (...parts: (number | string)[]) => new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : [p])));
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le16 = (n: number) => [n & 255, (n >>> 8) & 255];
const le24 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];
const le32 = (n: number) => [...le16(n & 0xffff), ...le16(n >>> 16)];

function png(width: number, height: number): Uint8Array {
  return bytes(0x89, 'PNG', 0x0d, 0x0a, 0x1a, 0x0a, ...be32(13), 'IHDR', ...be32(width), ...be32(height), 8, 6, 0, 0, 0);
}
function jpeg(width: number, height: number, orientation?: number, littleEndian = false): Uint8Array {
  const parts: number[] = [0xff, 0xd8];
  if (orientation) {
    const tiff = littleEndian
      ? [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0, 0, 0, 0, 0]
      : [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0];
    const body = [...bytes('Exif', 0, 0), ...tiff];
    parts.push(0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255, ...body);
  }
  const sof = [8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1];
  parts.push(0xff, 0xc0, 0, sof.length + 2, ...sof, 0xff, 0xd9);
  return new Uint8Array(parts);
}
const webpVp8 = (w: number, h: number) => bytes('RIFF', ...le32(30), 'WEBP', 'VP8 ', ...le32(10), 0, 0, 0, 0x9d, 0x01, 0x2a, ...le16(w), ...le16(h));
const webpVp8l = (w: number, h: number) => bytes('RIFF', ...le32(30), 'WEBP', 'VP8L', ...le32(5), 0x2f, ...le32(((w - 1) | ((h - 1) << 14)) >>> 0));
const webpVp8x = (w: number, h: number) => bytes('RIFF', ...le32(30), 'WEBP', 'VP8X', ...le32(10), 0, 0, 0, 0, ...le24(w - 1), ...le24(h - 1));
const heic = () => bytes(0, 0, 0, 24, 'ftyp', 'heic', 0, 0, 0, 0);

/** Mirrors the rota importer's OCR validation rules (packages/rota-import validateOcrDocument). */
function assertValidOcrDocument(doc: OcrDocument): void {
  assert.ok(doc.width > 0 && doc.height > 0);
  for (const w of doc.words) {
    assert.deepEqual(Object.keys(w).sort(), ['bbox', 'confidence', 'text']);
    assert.ok(w.text.length > 0 && w.text.length <= MAX_WORD_LENGTH, w.text);
    assert.ok(w.confidence >= 0 && w.confidence <= 1, String(w.confidence));
    const b = w.bbox;
    assert.ok([b.x0, b.y0, b.x1, b.y1].every(Number.isFinite));
    assert.ok(b.x0 <= b.x1 && b.y0 <= b.y1 && b.x0 >= 0 && b.y0 >= 0 && b.x1 <= doc.width && b.y1 <= doc.height, JSON.stringify(b));
  }
}

function fakeScratch(fail = false) {
  const live = new Set<string>();
  const log: string[] = [];
  let n = 0;
  const scratch: OcrScratchFiles = {
    write: async (data, ext) => {
      if (fail) throw new Error('disk full');
      const url = `file:///cache/synclife-ocr/${++n}.${ext}`;
      live.add(url);
      log.push(`write ${ext} ${data.length}`);
      return url;
    },
    remove: async (url) => {
      live.delete(url);
      log.push(`remove ${url}`);
    },
  };
  return { scratch, live, log };
}

const unwrap = (r: Result<OcrDocument>): OcrDocument => {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
};

// ------------------------------------------------------------- image headers
test('image types are sniffed from content and sizes read from headers', () => {
  assert.equal(sniffOcrImageType(png(1, 1)), 'image/png');
  assert.equal(sniffOcrImageType(jpeg(1, 1)), 'image/jpeg');
  assert.equal(sniffOcrImageType(webpVp8(1, 1)), 'image/webp');
  assert.equal(sniffOcrImageType(heic()), 'image/heic');
  assert.equal(sniffOcrImageType(bytes(0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 0, 0, 0)), 'image/tiff');
  assert.equal(sniffOcrImageType(bytes('%PDF-1.7 synthetic')), null);
  assert.deepEqual(readImageSize(png(1240, 1754)), { width: 1240, height: 1754 });
  assert.deepEqual(readImageSize(webpVp8(800, 600)), { width: 800, height: 600 });
  assert.deepEqual(readImageSize(webpVp8l(801, 601)), { width: 801, height: 601 });
  assert.deepEqual(readImageSize(webpVp8x(4032, 3024)), { width: 4032, height: 3024 });
  assert.equal(readImageSize(heic()), null, 'HEIC size comes from the Vision plugin, not the header');
  assert.equal(readImageSize(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 2, 0, 0, 0, 0, 0, 0)), null, 'truncated JPEG');
});

test('JPEG size follows the EXIF orientation (big- and little-endian)', () => {
  assert.deepEqual(readImageSize(jpeg(4032, 3024)), { width: 4032, height: 3024 });
  assert.deepEqual(readImageSize(jpeg(4032, 3024, 1)), { width: 4032, height: 3024 });
  assert.deepEqual(readImageSize(jpeg(4032, 3024, 3)), { width: 4032, height: 3024 });
  assert.deepEqual(readImageSize(jpeg(4032, 3024, 6)), { width: 3024, height: 4032 }, 'rotated 90°: stored landscape, shown portrait');
  assert.deepEqual(readImageSize(jpeg(4032, 3024, 8, true)), { width: 3024, height: 4032 });
});

// ------------------------------------------------------------- Vision mapping
const SIZE = { width: 1000, height: 2000 };

test('Vision: normalised bottom-left rectangles become top-left pixel boxes', () => {
  assert.deepEqual(visionRectToPixels({ x: 0.1, y: 0.75, width: 0.2, height: 0.05 }, SIZE), { x0: 100, y0: 400, x1: 300, y1: 500 });
  assert.deepEqual(visionRectToPixels({ x: -0.1, y: 0.95, width: 0.3, height: 0.2 }, SIZE), { x0: 0, y0: 0, x1: 200, y1: 100 }, 'clamped to the image');
  assert.equal(visionRectToPixels({ x: Number.NaN, y: 0, width: 1, height: 1 }, SIZE), null);
});

const VISION: VisionTextResult = {
  width: 1000,
  height: 2000,
  observations: [
    {
      text: 'SAM R. E 08:00-16:00',
      confidence: 0.92,
      box: { x: 0.1, y: 0.75, width: 0.6, height: 0.05 },
      words: [
        { text: 'SAM', box: { x: 0.1, y: 0.75, width: 0.1, height: 0.05 } },
        { text: 'R.', box: { x: 0.21, y: 0.75, width: 0.05, height: 0.05 } },
        { text: 'E', box: { x: 0.3, y: 0.75, width: 0.03, height: 0.05 } },
        { text: '08:00-16:00', box: { x: 0.4, y: 0.75, width: 0.3, height: 0.05 } },
      ],
    },
    // A plugin build without word boxes: words are placed proportionally along the line.
    { text: 'OFF  L', confidence: 0.5, box: { x: 0, y: 0.5, width: 0.6, height: 0.05 } },
    { text: '   ', confidence: 1, box: { x: 0, y: 0, width: 0.1, height: 0.1 } },
  ],
};

test('Vision: words keep their line confidence; missing word boxes are split proportionally', () => {
  const doc = mapVisionResult(VISION);
  assertValidOcrDocument(doc);
  assert.equal(doc.width, 1000);
  assert.deepEqual(doc.words.map((w) => w.text), ['SAM', 'R.', 'E', '08:00-16:00', 'OFF', 'L']);
  assert.deepEqual(doc.words[3], { text: '08:00-16:00', confidence: 0.92, bbox: { x0: 400, y0: 400, x1: 700, y1: 500 } });
  assert.deepEqual(doc.words[4], { text: 'OFF', confidence: 0.5, bbox: { x0: 0, y0: 900, x1: 300, y1: 1000 } });
  assert.deepEqual(doc.words[5]?.bbox, { x0: 500, y0: 900, x1: 600, y1: 1000 });
  assert.deepEqual(splitLineProportionally('', { x0: 0, y0: 0, x1: 1, y1: 1 }), []);
  assert.throws(() => mapVisionResult({ ...VISION, width: 0 }));
});

// ------------------------------------------------------------- ML Kit mapping
const MLKIT = {
  text: 'synthetic',
  blocks: [
    {
      text: 'SAM R. E',
      lines: [
        {
          text: 'SAM R. E',
          elements: [
            { text: 'SAM', boundingBox: { left: 100, top: 400, right: 200, bottom: 500 } },
            { text: 'R.', boundingBox: { left: 210, top: 400, right: 260, bottom: 500 }, confidence: 0.81 },
            { text: 'E', boundingBox: { left: 300, top: 400, right: 330, bottom: 500 }, confidence: 7 },
            { text: 'no-box' },
            { text: 'x'.repeat(MAX_WORD_LENGTH + 1), boundingBox: { left: 0, top: 0, right: 1, bottom: 1 } },
          ],
        },
        { text: 'L', confidence: 0.66, elements: [{ text: '\u0007L\n', boundingBox: { left: 990, top: 1990, right: 1010, bottom: 2010 } }] },
      ],
    },
  ],
};

test('ML Kit: element, then line confidence, else the documented fallback; malformed words dropped; boxes clamped', () => {
  const doc = mapMlKitResult(MLKIT, SIZE);
  assertValidOcrDocument(doc);
  assert.deepEqual(doc.words.map((w) => [w.text, w.confidence]), [
    ['SAM', DEFAULT_UNREPORTED_CONFIDENCE],
    ['R.', 0.81],
    ['E', 1],
    ['L', 0.66],
  ]);
  assert.deepEqual(doc.words[3]?.bbox, { x0: 990, y0: 1990, x1: 1000, y1: 2000 });
  assert.equal(mapMlKitResult(MLKIT, SIZE, 0.3).words[0]?.confidence, 0.3);
  assert.equal(cleanWordText('  ok\t'), 'ok');
  assert.equal(cleanWordText(42), null);
});

test('ML Kit: a plugin that ignored EXIF rotation is detected and the size swapped', () => {
  const sideways = { blocks: [{ lines: [{ elements: [{ text: 'E', boundingBox: { left: 1500, top: 10, right: 1600, bottom: 60 } }] }] }] };
  const doc = mapMlKitResult(sideways, { width: 1000, height: 2000 });
  assert.deepEqual({ w: doc.width, h: doc.height }, { w: 2000, h: 1000 });
  assertValidOcrDocument(doc);
});

// ------------------------------------------------------------- engines
test('Vision engine: on-device call with language correction off; the scratch copy is always removed', async () => {
  const { scratch, live, log } = fakeScratch();
  const calls: unknown[] = [];
  const plugin: VisionTextRecognitionPlugin = {
    recognizeText: async (o) => {
      calls.push(o);
      return VISION;
    },
  };
  const engine = createVisionOcrEngine({ plugin, scratch });
  assert.equal(engine.reportsConfidence, true);
  assert.match(engine.name, /^apple-vision/);
  const doc = unwrap(await engine.recognize({ bytes: jpeg(1000, 2000), mimeType: 'image/jpg' }));
  assertValidOcrDocument(doc);
  assert.deepEqual(calls, [{ path: 'file:///cache/synclife-ocr/1.jpg', languages: ['en-GB'], level: 'accurate', usesLanguageCorrection: false }]);
  assert.equal(live.size, 0);
  assert.ok(unwrap(await engine.recognize({ bytes: heic(), mimeType: 'image/heic' })), 'HEIC accepted on iOS');
  assert.deepEqual(log.filter((l) => l.startsWith('remove')).length, 2);
});

test('engines fail safely: no text leaks into errors, scratch removed on failure, inputs validated', async () => {
  const { scratch, live } = fakeScratch();
  const secret = 'SAM R. 07700 900123 E 08:00';
  const failing: VisionTextRecognitionPlugin = {
    recognizeText: async () => {
      throw new Error(`native error near "${secret}"`);
    },
  };
  const engine = createVisionOcrEngine({ plugin: failing, scratch });
  const failed = await engine.recognize({ bytes: png(10, 10), mimeType: 'image/png' });
  assert.equal(failed.ok, false);
  assert.ok(!failed.ok && failed.error.code === 'unknown' && !failed.error.message.includes('SAM'));
  assert.equal(live.size, 0, 'scratch copy removed after a failure');

  const ok = createVisionOcrEngine({ plugin: { recognizeText: async () => VISION }, scratch });
  const cases: [Uint8Array, string, string][] = [
    [new Uint8Array(0), 'image/png', 'empty'],
    [png(10, 10), 'image/jpeg', 'does not match'],
    [bytes('%PDF-1.7 synthetic'), 'application/pdf', 'images'],
    [new Uint8Array(25 * 1024 * 1024 + 1), 'image/png', '25 MB'],
  ];
  for (const [data, mimeType, needle] of cases) {
    const r = await ok.recognize({ bytes: data, mimeType });
    assert.ok(!r.ok && r.error.code === 'invalid' && r.error.message.includes(needle), `${needle}: ${JSON.stringify(r)}`);
  }
  const broken = await createVisionOcrEngine({ plugin: { recognizeText: async () => VISION }, scratch: fakeScratch(true).scratch }).recognize({ bytes: png(1, 1), mimeType: 'image/png' });
  assert.ok(!broken.ok && broken.error.code === 'unknown');
});

test('engines honour AbortSignal before and after the native call', async () => {
  const { scratch, live } = fakeScratch();
  const before = new AbortController();
  before.abort();
  let calls = 0;
  const engine = createVisionOcrEngine({ plugin: { recognizeText: async () => (calls++, VISION) }, scratch });
  const r1 = await engine.recognize({ bytes: png(1, 1), mimeType: 'image/png' }, { signal: before.signal });
  assert.ok(!r1.ok && /cancelled/.test(r1.error.message));
  assert.equal(calls, 0);
  const during = new AbortController();
  const slow = createVisionOcrEngine({ plugin: { recognizeText: async () => (during.abort(), VISION) }, scratch });
  const r2 = await slow.recognize({ bytes: png(1, 1), mimeType: 'image/png' }, { signal: during.signal });
  assert.ok(!r2.ok && /cancelled/.test(r2.error.message));
  assert.equal(live.size, 0);
});

test('ML Kit engine: bundled-model call with the path; size from the header; Android-decodable types only', async () => {
  const { scratch, live } = fakeScratch();
  const calls: unknown[] = [];
  const plugin: MlKitTextRecognitionPlugin = {
    processImage: async (o) => {
      calls.push(o);
      return MLKIT;
    },
  };
  const engine = createMlKitOcrEngine({ plugin, scratch });
  assert.equal(engine.reportsConfidence, false);
  const doc = unwrap(await engine.recognize({ bytes: jpeg(1000, 2000), mimeType: 'image/jpeg' }));
  assert.deepEqual({ w: doc.width, h: doc.height, n: doc.words.length }, { w: 1000, h: 2000, n: 4 });
  assert.deepEqual(calls, [{ path: 'file:///cache/synclife-ocr/1.jpg' }]);
  const sideways = unwrap(await engine.recognize({ bytes: jpeg(2000, 1000, 6), mimeType: 'image/jpeg' }));
  assert.deepEqual({ w: sideways.width, h: sideways.height }, { w: 1000, h: 2000 }, 'EXIF orientation applied');
  const tiff = await engine.recognize({ bytes: bytes(0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 0, 0, 0), mimeType: 'image/tiff' });
  assert.ok(!tiff.ok && tiff.error.code === 'invalid');
  const noHeader = await engine.recognize({ bytes: bytes(0xff, 0xd8, 0xff, 0xe0, 0, 2, 0, 0, 0, 0, 0, 0), mimeType: 'image/jpeg' });
  assert.ok(!noHeader.ok && noHeader.error.code === 'unknown');
  assert.equal(live.size, 0);
});

test('platform selection: Vision on iOS, ML Kit on Android, none on the web or without the plugin', async () => {
  const { scratch } = fakeScratch();
  const vision: VisionTextRecognitionPlugin = { recognizeText: async () => VISION };
  const mlkit: MlKitTextRecognitionPlugin = { processImage: async () => MLKIT };
  assert.match(createNativeOcrEngine({ platform: 'ios', scratch, vision, mlkit })?.name ?? '', /apple-vision/);
  assert.match(createNativeOcrEngine({ platform: 'android', scratch, vision, mlkit })?.name ?? '', /google-mlkit/);
  assert.equal(createNativeOcrEngine({ platform: 'web', scratch, vision, mlkit }), undefined);
  assert.equal(createNativeOcrEngine({ platform: 'ios', scratch, mlkit }), undefined);

  const fsCalls: string[] = [];
  const Filesystem = {
    writeFile: async () => ({ uri: 'file:///x' }),
    deleteFile: async () => undefined,
    rmdir: async (o: { path: string }) => void fsCalls.push(`rmdir ${o.path}`),
  };
  const web = await createMobileOcrEngine({ Capacitor: { getPlatform: () => 'web', isNativePlatform: () => false }, Filesystem, VisionTextRecognition: vision });
  assert.equal(web, undefined);
  const ios = await createMobileOcrEngine({ Capacitor: { getPlatform: () => 'ios', isNativePlatform: () => true }, Filesystem, VisionTextRecognition: vision });
  assert.match(ios?.name ?? '', /apple-vision/);
  assert.deepEqual(fsCalls, ['rmdir synclife-ocr'], 'leftovers from an interrupted run are purged');
});

test('scratch files: random names in the private cache, base64 content, delete only own files', async () => {
  const ops: string[] = [];
  const store = new Map<string, string>();
  const fs = {
    writeFile: async (o: { path: string; data: string; directory: string; recursive?: boolean }) => {
      ops.push(`write ${o.directory} ${o.path} ${o.recursive}`);
      store.set(o.path, o.data);
      return { uri: `file:///data/cache/${o.path}` };
    },
    deleteFile: async (o: { path: string; directory: string }) => {
      ops.push(`delete ${o.directory} ${o.path}`);
      store.delete(o.path);
    },
  };
  const scratch = createCapacitorScratchFiles(fs, () => '0123456789abcdef');
  const url = await scratch.write(png(2, 2), 'png');
  assert.equal(url, 'file:///data/cache/synclife-ocr/0123456789abcdef.png');
  assert.equal(store.get('synclife-ocr/0123456789abcdef.png'), bytesToBase64(png(2, 2)));
  await scratch.remove('file:///data/cache/something-else.png');
  await scratch.remove(url);
  await scratch.remove(url);
  assert.deepEqual(ops, ['write CACHE synclife-ocr/0123456789abcdef.png true', 'delete CACHE synclife-ocr/0123456789abcdef.png']);
  await assert.rejects(scratch.write(png(1, 1), '../x'));
  await assert.rejects(createCapacitorScratchFiles(fs, () => '../../etc').write(png(1, 1), 'png'));
  const random = createCapacitorScratchFiles(fs);
  const a = await random.write(png(1, 1), 'png');
  const b = await random.write(png(1, 1), 'png');
  assert.notEqual(a, b);
  assert.equal(bytesToBase64(new Uint8Array([0, 255, 1])), Buffer.from([0, 255, 1]).toString('base64'));
});
