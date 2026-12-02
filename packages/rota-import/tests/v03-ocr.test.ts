// Contract v0.3 adoption, OCR boundary: engine types come from @synclife/contracts, failures carry
// an OcrFailureReason, `reportsConfidence: false` keeps placeholder confidence out of the
// low-confidence flag, `acceptsMimeTypes` lets an engine read types it decodes itself, and
// DraftBatch.page says which image the evidence boxes refer to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDraftBatch } from '@synclife/contracts';
import type { OcrDocument, OcrEngine as ContractOcrEngine, OcrFailureReason, Result } from '@synclife/contracts';
import { buildOcrDocument } from '../fixtures/builder';
import { doc, SAM_TEMPLATE, TWO_WEEK } from '../fixtures/rotas';
import { encodePng } from '../src/image/index';
import { createNodeImageDecoder } from '../src/node/png';
import { OCR_ERROR_CODE, type OcrEngine, type PdfPageText, type PdfSource } from '../src/index';
import { adapter, SAM_CTX } from './helpers/setup';

const PNG = encodePng({ width: 64, height: 32, data: new Uint8Array(64 * 32).fill(255) });
const image = (bytes: Uint8Array = PNG, mimeType = 'image/png') => ({ kind: 'image' as const, name: 'r', mimeType, bytes });
const engineReturning = (r: () => Result<OcrDocument> | Promise<Result<OcrDocument>>, extra: Partial<OcrEngine> = {}): OcrEngine => ({ name: 'fake', recognize: async () => r(), ...extra });

test('v0.3: the package re-exports the contract OcrEngine (one definition)', () => {
  const e: ContractOcrEngine = engineReturning(() => ({ ok: true, value: doc(TWO_WEEK) }), { reportsConfidence: true, acceptsMimeTypes: ['image/heic'] });
  const mine: OcrEngine = e; // the same type both ways
  assert.equal(mine.name, 'fake');
  const all: OcrFailureReason[] = ['engine_unavailable', 'engine_failed', 'timeout', 'cancelled', 'unreadable_image', 'image_too_large', 'image_too_small', 'unsupported_type'];
  assert.deepEqual(Object.keys(OCR_ERROR_CODE).sort(), [...all].sort());
});

test('v0.3: every OCR failure is returned with an OcrFailureReason', async () => {
  const reasonOf = async (engine: OcrEngine | undefined, input = image()) => {
    const r = await adapter(engine ? { ocrEngine: engine } : {}).extract(input, SAM_TEMPLATE, SAM_CTX);
    assert.ok(!r.ok);
    return [r.error.code, r.error.reason];
  };
  assert.deepEqual(await reasonOf(undefined), ['unknown', 'engine_unavailable']);
  const any = engineReturning(() => ({ ok: true, value: doc(TWO_WEEK) }));
  assert.deepEqual(await reasonOf(any, image(new Uint8Array())), ['invalid', 'unreadable_image']);
  assert.deepEqual(await reasonOf(any, image(PNG, 'image/gif')), ['invalid', 'unsupported_type']);
  assert.deepEqual(await reasonOf(any, image(new Uint8Array(26 * 1024 * 1024).fill(1))), ['invalid', 'image_too_large']);
  // Engine errors: a contract reason is passed on (with a plain message, never the engine's text) ...
  for (const reason of ['engine_unavailable', 'timeout', 'image_too_small', 'cancelled'] as const) {
    const e = engineReturning(() => ({ ok: false, error: { code: 'unknown', message: 'native detail /private/var/…', reason } }));
    const r = await adapter({ ocrEngine: e }).extract(image(), SAM_TEMPLATE, SAM_CTX);
    assert.ok(!r.ok && r.error.reason === reason && r.error.code === OCR_ERROR_CODE[reason] && !r.error.message.includes('native'), reason);
  }
  // ... an error without one is engine_failed, or unreadable_image when the engine said `invalid`.
  assert.deepEqual(await reasonOf(engineReturning(() => ({ ok: false, error: { code: 'unknown', message: 'x' } }))), ['unknown', 'engine_failed']);
  assert.deepEqual(await reasonOf(engineReturning(() => ({ ok: false, error: { code: 'invalid', message: 'x', reason: 'made_up' } }))), ['invalid', 'unreadable_image']);
  assert.deepEqual(await reasonOf(engineReturning(() => ({ ok: true, value: { width: -1 } as unknown as OcrDocument }))), ['unknown', 'engine_failed']);
  // Cancelled before the engine runs.
  const ac = new AbortController();
  ac.abort();
  const c = await adapter({ ocrEngine: any }).extract(image(), SAM_TEMPLATE, SAM_CTX, { signal: ac.signal });
  assert.ok(!c.ok && c.error.reason === 'cancelled');
});

test('v0.3: reportsConfidence false keeps placeholder confidence out of the low-confidence flag', async () => {
  // Every word at 0.5 (below the 0.6 flag): a measured 0.5 is flagged, a placeholder is not.
  const d = doc(TWO_WEEK);
  const low: OcrDocument = { ...d, words: d.words.map((w) => ({ ...w, confidence: 0.5, text: w.text === 'OFF' ? '0FF' : w.text })) };
  const read = async (reportsConfidence: boolean | undefined) => {
    const r = await adapter({ ocrEngine: engineReturning(() => ({ ok: true, value: low }), reportsConfidence === undefined ? {} : { reportsConfidence }) }).extract(image(), SAM_TEMPLATE, SAM_CTX);
    assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
    return r.value;
  };
  const measured = await read(true);
  const unset = await read(undefined);
  const placeholder = await read(false);
  assert.ok(measured.warnings.some((w) => w.code === 'low_confidence'));
  assert.ok(unset.warnings.some((w) => w.code === 'low_confidence'), 'absent means the engine measures confidence');
  assert.ok(!placeholder.warnings.some((w) => w.code === 'low_confidence'));
  assert.deepEqual(placeholder.shifts.map((s) => s.code.value), measured.shifts.map((s) => s.code.value));
  // Parsing evidence still counts: "0FF" is matched to OFF with a lower confidence and a note.
  const off = placeholder.shifts.find((s) => s.code.value === 'OFF')!;
  assert.ok(off.code.confidence < 1 && /Read as "0FF"/.test(off.code.note ?? ''));
  const early = placeholder.shifts.find((s) => s.code.value === 'E')!;
  assert.equal(early.code.confidence, 1);
});

test('v0.3: acceptsMimeTypes lets an engine read a type it decodes itself (HEIC), checked first', async () => {
  const heic = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0, 0x6d, 0x69, 0x66, 0x31, 0x68, 0x65, 0x69, 0x63, 1, 2, 3, 4]);
  const seen: { mimeType: string; pixels: boolean }[] = [];
  const vision: OcrEngine = {
    name: 'vision-fake',
    acceptsMimeTypes: ['image/heic', 'image/heif'],
    async recognize(img) {
      seen.push({ mimeType: img.mimeType, pixels: !!img.pixels });
      return { ok: true, value: doc(TWO_WEEK) };
    },
  };
  let prepared = 0;
  const a = adapter({ ocrEngine: vision, imagePreparer: { name: 'spy', offMainThread: false, prepare: async () => (prepared++, { ok: false, error: { code: 'unknown', message: 'no' } }) } });
  const r = await a.extract(image(heic, 'image/HEIC'), SAM_TEMPLATE, SAM_CTX);
  assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
  assert.deepEqual(seen, [{ mimeType: 'image/heic', pixels: false }]);
  assert.equal(prepared, 0, 'never decoded or preprocessed here');
  assert.deepEqual(r.value.page, { width: doc(TWO_WEEK).width, height: doc(TWO_WEEK).height, kind: 'source' });
  // Not declared by the engine: refused before it runs. Declared, but the bytes are not HEIC: refused.
  const plain = await adapter({ ocrEngine: { ...vision, acceptsMimeTypes: [] } }).extract(image(heic, 'image/heic'), SAM_TEMPLATE, SAM_CTX);
  assert.ok(!plain.ok && plain.error.reason === 'unsupported_type');
  for (const bytes of [PNG, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])]) {
    const bad = await a.extract(image(bytes, 'image/heic'), SAM_TEMPLATE, SAM_CTX);
    assert.ok(!bad.ok && bad.error.reason === 'unsupported_type');
  }
  const huge = await a.extract(image(new Uint8Array(26 * 1024 * 1024), 'image/heic'), SAM_TEMPLATE, SAM_CTX);
  assert.ok(!huge.ok && huge.error.reason === 'image_too_large');
  assert.equal(seen.length, 1);
});

test('v0.3: DraftBatch.page names the image the evidence boxes refer to', async () => {
  const d = doc(TWO_WEEK);
  const engine = engineReturning(() => ({ ok: true, value: d }));
  // OCR document supplied by the caller, and an image read as it is: the source image.
  const ocr = await adapter().extract({ kind: 'ocr', name: 'x', document: d }, SAM_TEMPLATE, SAM_CTX);
  assert.ok(ocr.ok && ocr.value.page?.kind === 'source' && ocr.value.page.width === d.width && ocr.value.page.height === d.height);
  const raw = await adapter({ ocrEngine: engine, preprocess: false }).extract(image(), SAM_TEMPLATE, SAM_CTX);
  assert.ok(raw.ok && raw.value.page?.kind === 'source');
  // Preprocessed photo: the normalised page (ExtractDetails.page maps it back to the photo).
  const pre = await adapter({ ocrEngine: engine, imageDecoder: createNodeImageDecoder() }).extractDetailed(image(), SAM_TEMPLATE, SAM_CTX);
  assert.ok(pre.ok, JSON.stringify(!pre.ok && pre.error));
  assert.equal(pre.value.batch.page?.kind, 'normalised');
  assert.ok(pre.value.page && pre.value.page.png());
  // PDF text layer (stacked pages, PDF units scaled): 'pdf'.
  const built = buildOcrDocument(TWO_WEEK.spec);
  const pages: PdfPageText[] = [{ width: built.width / 2, height: built.height / 2, items: built.words.map((w) => ({ str: w.text, x: w.bbox.x0 / 2, y: w.bbox.y1 / 2, width: (w.bbox.x1 - w.bbox.x0) / 2, height: (w.bbox.y1 - w.bbox.y0) / 2 })) }];
  const pdf: PdfSource = { readText: async () => ({ ok: true, value: pages }) };
  const p = await adapter({ pdf }).extract({ kind: 'pdf', name: 'r.pdf', bytes: new TextEncoder().encode('%PDF-1.7\n') }, SAM_TEMPLATE, SAM_CTX);
  assert.ok(p.ok && p.value.page?.kind === 'pdf' && Number.isInteger(p.value.page.width) && Number.isInteger(p.value.page.height));
  for (const b of [ocr, raw, p]) assert.ok(b.ok && parseDraftBatch(b.value).ok);
  // Every evidence box lies inside the page it names.
  for (const s of p.value.shifts) {
    for (const f of [s.date, s.code, s.start, s.end]) {
      const bb = f.evidence?.bbox;
      if (bb) assert.ok(bb.x1 <= p.value.page!.width && bb.y1 <= p.value.page!.height);
    }
  }
});
