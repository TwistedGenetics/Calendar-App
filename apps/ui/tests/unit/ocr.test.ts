// ISS-028 (UI side): Rota Import with a real on-device OCR engine. A fake OcrEngine is
// registered exactly as a shell would (registerOcrEngine / PlatformServices.ocrEngine);
// it "reads" the synthetic sample rota, or misbehaves on purpose. Nothing here touches
// a network; the pipeline is the real @synclife/rota-import.
import { NOW } from './setup';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { err, ok } from '@synclife/contracts';
import type { OcrDocument, PlatformServices, Result } from '@synclife/contracts';
import { IDS } from '@synclife/contracts/fixtures';
import { encodePng, type OcrEngine, type OcrImage, type OcrRecognizeOptions } from '@synclife/rota-import';
import { sampleRota } from '../../src/data/sampleRota';
import { findOcrEngine, registerOcrEngine, templateFor } from '../../src/services/rota';
import { checkImage, READ_TIMEOUT_MS, readProblemText, type ReadPhase } from '../../src/services/rotaReader';
import { createHarness } from './harness';

const template = templateFor(IDS.jamie, 'Jamie', 'Europe/London');
const sample = sampleRota(NOW, 'first', 'Jamie');
const ctx = { calendarId: IDS.jamieWork, now: '2026-12-01T10:30:00Z' };

/** A small synthetic PNG (a grey page with one dark bar). */
function png(width = 64, height = 48): Uint8Array {
  const data = new Uint8Array(width * height).fill(235);
  for (let y = 10; y < 14; y++) for (let x = 8; x < width - 8; x++) data[y * width + x] = 20;
  return encodePng({ width, height, data });
}
const image = (bytes = png()) => ({ kind: 'image' as const, name: 'rota.png', mimeType: 'image/png', bytes });

type Behaviour = 'sample' | 'hang' | 'ignore-signal' | 'unavailable' | 'unavailable-reason' | 'invalid' | 'throw' | 'error' | 'engine-timeout';

function fakeEngine(behaviour: Behaviour) {
  const calls: { image: OcrImage; options: OcrRecognizeOptions | undefined; aborted: boolean }[] = [];
  const engine: OcrEngine = {
    name: 'fake-ocr (unit test)',
    async recognize(img, options): Promise<Result<OcrDocument>> {
      const call = { image: img, options, aborted: false };
      calls.push(call);
      options?.signal?.addEventListener('abort', () => (call.aborted = true));
      switch (behaviour) {
        case 'sample':
          return ok(sample.document);
        case 'hang':
          return new Promise((resolve) => options?.signal?.addEventListener('abort', () => resolve(err('unknown', 'Text recognition was cancelled.'))));
        case 'ignore-signal':
          return new Promise(() => {});
        case 'unavailable':
          return err('unknown', 'Text recognition could not start.', { reason: 'engine_unavailable' });
        case 'unavailable-reason':
          return err('unknown', 'Worker blocked', { reason: 'engine_unavailable' });
        case 'invalid':
          return err('invalid', 'Not an image the engine can read.');
        case 'throw':
          throw new Error('boom');
        case 'error':
          return err('unknown', 'Something inside the engine failed.');
        case 'engine-timeout':
          return err('unknown', 'Text recognition took too long.', { reason: 'timeout' });
      }
    },
  };
  return { engine, calls };
}

afterEach(() => registerOcrEngine(null));

async function readerWith(behaviour: Behaviour | null) {
  const fake = behaviour ? fakeEngine(behaviour) : null;
  registerOcrEngine(fake?.engine ?? null);
  const h = await createHarness();
  return { h, reader: h.controller.reader, calls: fake?.calls ?? [] };
}

test('without an engine the honest copy stays: photos are refused, the sample rota still reads', async () => {
  const { h, reader } = await readerWith(null);
  assert.equal(h.controller.ocrEngine, null);
  const r = await reader.read(image(), template, ctx);
  assert.ok(!r.ok && r.problem === 'no-engine');
  assert.equal(readProblemText('no-engine', 'rota.png'), 'This device can’t read rota photos yet: on-device text recognition isn’t available in this version. Try the sample rota to see how the review works.');
  const s = await reader.read({ kind: 'ocr', name: 'Synthetic sample rota', document: sample.document }, template, ctx);
  assert.ok(s.ok && s.batch.shifts.length === 5);
});

test('a registered engine reads the photo on this device: phases, the AbortSignal, and a batch ready for review', async () => {
  const { h, reader, calls } = await readerWith('sample');
  assert.equal(h.controller.ocrEngine, 'fake-ocr (unit test)');
  const phases: ReadPhase[] = [];
  const r = await reader.read(image(), template, ctx, { onPhase: (p) => phases.push(p) });
  assert.ok(r.ok, r.ok ? '' : r.message);
  if (!r.ok) return;
  assert.deepEqual(phases, ['checking', 'recognising', 'interpreting']);
  assert.equal(calls.length, 1);
  assert.ok(calls[0]!.options?.signal instanceof AbortSignal, 'the engine receives a signal it can honour');
  assert.equal(r.batch.shifts.length, 5);
  // The shared adapter can review the batch (template registered for compare and reviseDraft).
  const events = Object.values(h.state.records).filter((e) => !e.deletedAt);
  const proposal = h.controller.rota.compare(r.batch, events);
  assert.ok(proposal.additions.length > 0);
  assert.ok(h.controller.rota.reviseDraft(r.batch, r.batch.shifts[0]!.draftId, { start: '08:00' }).ok);
});

test('the platform can offer the engine instead of registering it', () => {
  const { engine } = fakeEngine('sample');
  assert.equal(findOcrEngine({ ocrEngine: engine } as unknown as PlatformServices), engine);
  assert.equal(findOcrEngine({ ocrEngine: { name: 'not an engine' } } as unknown as PlatformServices), null);
});

test('Cancel aborts the engine and returns at once; nothing is reported later', async () => {
  const { reader, calls } = await readerWith('hang');
  const cancel = new AbortController();
  const pending = reader.read(image(), template, ctx, { signal: cancel.signal });
  while (calls.length === 0) await new Promise((r) => setTimeout(r, 1));
  cancel.abort();
  const r = await pending;
  assert.ok(!r.ok && r.problem === 'cancelled');
  assert.equal(calls[0]!.aborted, true, 'the engine was told to stop');
  assert.equal(readProblemText('cancelled', 'rota.png'), 'Reading stopped. Nothing was saved.');
});

test('Cancel works even when an engine ignores the signal', async () => {
  const { reader, calls } = await readerWith('ignore-signal');
  const cancel = new AbortController();
  const pending = reader.read(image(), template, ctx, { signal: cancel.signal });
  while (calls.length === 0) await new Promise((r) => setTimeout(r, 1));
  cancel.abort();
  const r = await pending;
  assert.ok(!r.ok && r.problem === 'cancelled');
});

test('a read that takes too long is stopped with a time-out message', async () => {
  const { reader, calls } = await readerWith('hang');
  const r = await reader.read(image(), template, ctx, { timeoutMs: 40 });
  assert.ok(!r.ok && r.problem === 'timeout');
  assert.equal(calls[0]!.aborted, true, 'the engine was stopped');
  assert.equal(
    readProblemText('timeout', 'rota.png', READ_TIMEOUT_MS),
    'Reading “rota.png” took longer than 2 minutes, so it was stopped. Nothing was saved. Try a closer, sharper photo of just the rota, or try again.',
  );
  const own = await (await readerWith('engine-timeout')).reader.read(image(), template, ctx);
  assert.ok(!own.ok && own.problem === 'timeout', 'the engine’s own time-out is reported the same way');
});

test('typed failures: engine failed to load, unreadable image, engine error', async () => {
  for (const [behaviour, problem] of [
    ['unavailable', 'engine-unavailable'],
    ['unavailable-reason', 'engine-unavailable'],
    ['invalid', 'unreadable'],
    ['throw', 'engine-failed'],
    ['error', 'engine-failed'],
  ] as const) {
    const { reader } = await readerWith(behaviour);
    const r = await reader.read(image(), template, ctx);
    assert.deepEqual(r.ok ? 'ok' : r.problem, problem, behaviour);
  }
  assert.equal(readProblemText('engine-unavailable', 'rota.png'), 'Text recognition couldn’t start on this device, so the photo wasn’t read. Nothing was uploaded. Try again, or try the sample rota.');
  assert.equal(readProblemText('unreadable', 'rota.png'), '“rota.png” couldn’t be read. Try a clear photo or screenshot of the rota (PNG, JPEG, WebP or TIFF).');
});

test('too large and unreadable images are refused before the engine sees them', async () => {
  const { reader, calls } = await readerWith('sample');
  const huge = png();
  // Declare 10,000 x 10,000 pixels (100 megapixels) in the PNG header.
  new DataView(huge.buffer, huge.byteOffset).setUint32(16, 10_000);
  new DataView(huge.buffer, huge.byteOffset).setUint32(20, 10_000);
  assert.deepEqual(checkImage(huge), { ok: false, problem: 'too-large' });
  const big = await reader.read(image(huge), template, ctx);
  assert.ok(!big.ok && big.problem === 'too-large');
  const heavy = new Uint8Array(25 * 1024 * 1024 + 1);
  heavy.set(png());
  assert.deepEqual(checkImage(heavy), { ok: false, problem: 'too-large' }, 'over 25 MB');
  const text = await reader.read(image(new TextEncoder().encode('Day Late Night')), template, ctx);
  assert.ok(!text.ok && text.problem === 'unsupported-type', 'not an image');
  const tiny = await reader.read(image(png(4, 4)), template, ctx);
  assert.ok(!tiny.ok && tiny.problem === 'too-small', 'too small to be a rota');
  assert.equal(calls.length, 0, 'the engine never saw any of them');
  assert.match(readProblemText('too-large', 'rota.png'), /too large to read on this device/);
});

test('a cancelled read finishing late cannot leak into the next one', async () => {
  const gate: { release: (() => void) | null } = { release: null };
  let first = true;
  const engine: OcrEngine = {
    name: 'fake-ocr (unit test)',
    recognize() {
      if (first) {
        first = false;
        return new Promise((resolve) => (gate.release = () => resolve(ok(sampleRota(NOW, 'second', 'Sam').document))));
      }
      return Promise.resolve(ok(sample.document));
    },
  };
  registerOcrEngine(engine);
  const h = await createHarness();
  const cancel = new AbortController();
  const a = h.controller.reader.read(image(), template, ctx, { signal: cancel.signal });
  while (!gate.release) await new Promise((r) => setTimeout(r, 1));
  cancel.abort();
  assert.ok(!(await a).ok);
  const b = h.controller.reader.read(image(), template, ctx);
  gate.release();
  const rb = await b;
  assert.ok(rb.ok && rb.batch.shifts.length === 5, 'the second read reports its own document');
});

test('with an engine, photos are decoded and preprocessed before recognition (the platform decoder reaches the adapter)', async () => {
  const fake = fakeEngine('sample');
  registerOcrEngine(fake.engine);
  const decoded: string[] = [];
  const imageDecoder = {
    name: 'spy decoder',
    async decode(bytes: Uint8Array, mimeType: string) {
      decoded.push(mimeType);
      const width = 64;
      const height = 48;
      const data = new Uint8ClampedArray(width * height * 4).fill(235);
      for (let y = 10; y < 14; y++) for (let x = 8; x < width - 8; x++) data.fill(20, (y * width + x) * 4, (y * width + x) * 4 + 3);
      void bytes;
      return ok({ width, height, data });
    },
  };
  const h = await createHarness({ imageDecoder });
  const r = await h.controller.reader.read(image(), template, ctx);
  assert.ok(r.ok, r.ok ? '' : r.message);
  assert.deepEqual(decoded, ['image/png'], 'the reader used the decoder');
  assert.equal(fake.calls[0]!.options?.preprocessed, true, 'the engine got the preprocessed page');
  assert.ok(fake.calls[0]!.image.pixels, 'as pixels');
  // The shared adapter (compare, approve, undo, and extract in tests) gets the same decoder.
  decoded.length = 0;
  assert.ok((await h.controller.rota.extract(image(), template, ctx)).ok);
  assert.deepEqual(decoded, ['image/png']);
});

test('platformImageDecoder(): the canvas decoder where the runtime can decode images, none otherwise', async () => {
  const { platformImageDecoder } = await import('../../src/services/rota');
  const g = globalThis as { createImageBitmap?: unknown };
  assert.equal(platformImageDecoder(), null, 'Node has no createImageBitmap');
  g.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
  try {
    assert.equal(platformImageDecoder()?.name, 'canvas');
  } finally {
    delete g.createImageBitmap;
  }
});

test('v0.3 OcrFailureReason (ui-008) is used as it is; messages are never parsed', async () => {
  const { problemFromOcrReason } = await import('../../src/services/rotaReader');
  assert.deepEqual(
    ['engine_unavailable', 'engine_failed', 'timeout', 'cancelled', 'unreadable_image', 'image_too_large', 'image_too_small', 'unsupported_type', 'something_new', undefined].map(problemFromOcrReason),
    ['engine-unavailable', 'engine-failed', 'timeout', 'cancelled', 'unreadable', 'too-large', 'too-small', 'unsupported-type', undefined, undefined],
  );
  for (const [reason, problem] of [
    ['engine_failed', 'engine-failed'],
    ['image_too_small', 'too-small'],
    ['unsupported_type', 'unsupported-type'],
    ['unreadable_image', 'unreadable'],
  ] as const) {
    // A message that says something else proves only the reason is read.
    const engine: OcrEngine = { name: 'typed-engine', recognize: async () => err('unknown', 'Text recognition could not start.', { reason }) };
    registerOcrEngine(engine);
    const h = await createHarness();
    const r = await h.controller.reader.read(image(), template, ctx);
    assert.deepEqual(r.ok ? 'ok' : r.problem, problem, reason);
  }
  assert.equal(readProblemText('too-small', 'tiny.png'), '“tiny.png” is too small to read. Try a larger photo or screenshot of the rota.');
  assert.equal(readProblemText('unsupported-type', 'notes.txt'), '“notes.txt” isn’t an image this device can read. Use a PNG, JPEG, WebP or TIFF photo or screenshot of the rota.');
});

test('ui-008: an engine error without a reason is judged by its code only, never by its message', async () => {
  for (const [code, problem] of [
    ['invalid', 'unreadable'],
    ['unknown', 'engine-failed'],
  ] as const) {
    registerOcrEngine({ name: 'reasonless', recognize: async () => err(code, 'Text recognition could not start.') });
    const h = await createHarness();
    const r = await h.controller.reader.read(image(), template, ctx);
    assert.deepEqual(r.ok ? 'ok' : r.problem, problem, code);
  }
});
