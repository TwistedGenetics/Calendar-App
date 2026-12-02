import { test } from 'node:test';
import { encodePng } from '../src/image/index';
import assert from 'node:assert/strict';
import { parseDraftBatch } from '@synclife/contracts';
import type { DraftBatch, OcrDocument, RotaInput } from '@synclife/contracts';
import { fixtureId, IDS } from '@synclife/contracts/fixtures';
import { buildOcrDocument, type TableSpec } from '../fixtures/builder';
import {
  ALL_FIXTURES,
  doc,
  MANY_STAFF,
  MISSING_HEADER_CELL,
  MULTI_WEEK,
  NO_MONTH,
  OTHER_STAFF,
  PROMPT_INJECTION,
  ROLLOVER,
  SAM_TEMPLATE,
  TWO_WEEK,
  UNKNOWN_CODE,
  UNREADABLE_HEADER_DATE,
  WEEKDAY_CONFLICT,
} from '../fixtures/rotas';
import type { OcrEngine } from '../src/index';
import { adapter, extractDoc, extractFixture, SAM_CTX, summary } from './helpers/setup';

const codes = (b: DraftBatch) => b.warnings.map((w) => w.code);

test('every fixture with ground truth is extracted exactly, and every batch passes parseDraftBatch', async () => {
  for (const f of ALL_FIXTURES) {
    const b = await extractFixture(adapter(), f);
    assert.ok(parseDraftBatch(b).ok, f.name);
    assert.equal(b.batchId, fixtureId(0xb001));
    assert.equal(b.calendarId, IDS.samWork);
    assert.equal(b.ownerId, IDS.sam);
    assert.equal(b.templateId, SAM_TEMPLATE.id);
    if (!f.expected) continue;
    assert.deepEqual(summary(b), f.expected.map((e) => [e.date, e.kind, e.code, e.start, e.end].join(' ')), f.name);
    b.shifts.forEach((s, i) => assert.equal(s.endsNextDay, f.expected![i]!.endsNextDay ?? false, `${f.name} #${i} endsNextDay`));
  }
});

test('never invents a field: nulls are exactly the unresolved required fields; every value has evidence or a template note', async () => {
  for (const f of ALL_FIXTURES) {
    const b = await extractFixture(adapter(), f);
    for (const s of b.shifts) {
      const required = s.kind === 'shift' ? (['date', 'code', 'start', 'end'] as const) : (['date', 'code'] as const);
      const nulls = required.filter((k) => s[k].value === null);
      const expected = s.kind === 'unknown' ? [...new Set([...nulls, 'code'])].sort() : [...nulls].sort();
      assert.deepEqual([...s.unresolved].sort(), expected, `${f.name} ${s.date.value}`);
      if (s.kind === 'unknown') assert.equal(s.code.value, null, 'unknown codes stay null');
      for (const k of ['date', 'code', 'start', 'end', 'breakMinutes'] as const) {
        const field = s[k];
        if (field.value === null) continue;
        const backed = !!field.evidence?.text || /template/i.test(field.note ?? '');
        assert.ok(backed, `${f.name} ${s.date.value} ${k} has no evidence`);
        assert.ok(field.confidence > 0 && field.confidence <= 1);
      }
      if (s.kind === 'off' || s.kind === 'leave') assert.deepEqual([s.start.value, s.end.value, s.breakMinutes.value], [null, null, null]);
      if (s.kind === 'unknown') assert.equal(s.breakMinutes.value, null);
    }
  }
});

test('other staff rows are never copied into the batch', async () => {
  const b = await extractFixture(adapter(), MANY_STAFF);
  const json = JSON.stringify(b);
  for (const name of OTHER_STAFF) assert.ok(!json.includes(name), `${name} leaked`);
  assert.ok(!json.includes('ZQ'), 'other staff codes leaked');
  assert.equal(b.personRow.value, 'SAM R.');
  assert.equal(b.personRow.confidence, 0.96);
  assert.ok(b.personRow.evidence?.bbox);
  const inj = JSON.stringify(await extractFixture(adapter(), PROMPT_INJECTION));
  for (const s of ['PRIYA', 'SYSTEM', 'admin', 'assistant']) assert.ok(!inj.includes(s), `${s} leaked`);
});

test('SCENARIOS.promptInjection: instruction text is an unrecognised code with suspicious_text warnings', async () => {
  const b = await extractFixture(adapter(), PROMPT_INJECTION);
  const cell = b.shifts.find((s) => s.date.value === '2026-12-08')!;
  assert.equal(cell.kind, 'unknown');
  assert.equal(cell.code.value, null);
  assert.deepEqual(cell.unresolved, ['code']);
  assert.match(cell.code.note!, /data only/);
  assert.equal(codes(b).filter((c) => c === 'suspicious_text').length, 2); // own row + elsewhere
  for (const w of b.warnings) assert.ok(!/ignore previous|delete all/i.test(w.message), 'warnings never quote the text');
  // The rest of the row is unaffected.
  assert.equal(b.shifts.filter((s) => s.kind === 'shift').length, 4);
});

test('Dec -> Jan rollover is resolved and warned', async () => {
  const b = await extractFixture(adapter(), ROLLOVER);
  assert.deepEqual(b.dateRange, { start: '2026-12-28', end: '2027-01-10' });
  assert.ok(codes(b).includes('year_rollover'));
});

test('multi-week: a block without its own caption continues from the previous block', async () => {
  const b = await extractFixture(adapter(), MULTI_WEEK);
  assert.deepEqual(b.dateRange, { start: '2026-11-30', end: '2026-12-20' });
  assert.equal(b.shifts.length, 21);
  assert.equal(b.personRow.value, 'Sam Roberts');
  const override = b.shifts.find((s) => s.date.value === '2026-12-11')!;
  assert.deepEqual([override.code.value, override.start.value, override.end.value], ['E', '08:00', '16:00']);
  assert.match(override.start.note!, /override your template/);
});

test('ambiguous dates are never guessed silently', async () => {
  for (const f of [UNREADABLE_HEADER_DATE, MISSING_HEADER_CELL, WEEKDAY_CONFLICT]) {
    const b = await extractFixture(adapter(), f);
    const unknownDate = b.shifts.filter((s) => s.date.value === null);
    assert.equal(unknownDate.length, 1, f.name);
    assert.deepEqual(unknownDate[0]!.unresolved, ['date'], f.name);
    assert.match(unknownDate[0]!.date.note!, /probably (Wed 9|Thu 10) December 2026/, f.name);
    assert.ok(codes(b).includes('ambiguous_date'), f.name);
  }
  const noMonth = await extractFixture(adapter(), NO_MONTH);
  assert.equal(noMonth.shifts[0]!.date.value, '2026-12-07');
  assert.ok(noMonth.shifts[0]!.date.confidence < 0.8);
  assert.ok(noMonth.warnings.some((w) => w.code === 'ambiguous_date' && /Assumed December 2026/.test(w.message)));
});

test('unknown codes are listed and left null', async () => {
  const b = await extractFixture(adapter(), UNKNOWN_CODE);
  const unknown = b.shifts.filter((s) => s.kind === 'unknown');
  assert.equal(unknown.length, 2);
  assert.ok(unknown.every((s) => s.code.value === null && s.unresolved.includes('code')));
  const withTimes = unknown.find((s) => s.date.value === '2026-12-10')!;
  assert.deepEqual([withTimes.start.value, withTimes.end.value], ['09:00', '17:00']); // printed, so shown as evidence
  assert.ok(b.warnings.some((w) => w.code === 'unknown_code' && w.message.includes('"XT"') && w.message.includes('"QQ"')));
});

const simpleSpec = (label = 'SAM R.', cells = ['E', 'L', 'N', 'OFF', 'E', 'E', 'OFF']): TableSpec => ({
  title: ['Rota December 2026'],
  blocks: [{ weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], header: ['7', '8', '9', '10', '11', '12', '13'], rows: [{ label, cells }, { label: 'ALEX P.', cells: ['L', 'L', 'L', 'L', 'L', 'L', 'L'] }] }],
});

test('low OCR confidence is surfaced per field; very low confidence becomes unknown', async () => {
  const document = buildOcrDocument(simpleSpec(), {
    confidence: ({ rowLabel, col }) => (rowLabel === 'SAM R.' && col === 1 ? 0.45 : rowLabel === 'SAM R.' && col === 2 ? 0.1 : undefined),
  });
  const b = await extractDoc(adapter(), document);
  const low = b.shifts[1]!;
  assert.equal(low.code.value, 'L');
  assert.equal(low.code.confidence, 0.45);
  assert.match(low.code.note!, /Low recognition confidence/);
  const unreadable = b.shifts[2]!;
  assert.equal(unreadable.kind, 'unknown');
  assert.equal(unreadable.code.value, null);
  assert.match(unreadable.code.note!, /Too unclear/);
  assert.ok(codes(b).includes('low_confidence'));
});

test('person row: not found, ambiguous and OCR-tolerant', async () => {
  const notFound = await extractDoc(adapter(), buildOcrDocument(simpleSpec('JORDAN T.')));
  assert.equal(notFound.personRow.value, null);
  assert.deepEqual(notFound.shifts, []);
  assert.equal(notFound.dateRange, null);
  assert.ok(codes(notFound).includes('person_not_found'));

  const twoSams: TableSpec = simpleSpec();
  twoSams.blocks[0]!.rows.push({ label: 'SAM R', cells: ['N', 'N', 'N', 'N', 'N', 'N', 'N'] });
  const ambiguous = await extractDoc(adapter(), buildOcrDocument(twoSams));
  assert.deepEqual(ambiguous.shifts, []);
  assert.ok(ambiguous.warnings.some((w) => w.code === 'person_not_found' && /2 rows match/.test(w.message)));

  const ocr = await extractDoc(adapter(), buildOcrDocument(simpleSpec('5AM R.')));
  assert.equal(ocr.personRow.value, '5AM R.');
  assert.match(ocr.personRow.note!, /recognition errors/);
  assert.equal(ocr.shifts.length, 7);
});

test('sourceFingerprint is stable for the same document and changes with its content', async () => {
  const a = await extractFixture(adapter(), TWO_WEEK);
  const b = await extractFixture(adapter({ newId: () => fixtureId(0xbeef) }), TWO_WEEK);
  assert.notEqual(a.batchId, b.batchId);
  assert.equal(a.sourceFingerprint, b.sourceFingerprint);
  assert.match(a.sourceFingerprint, /^sha256:[0-9a-f]{64}$/);
  // Confidence changes and word order in the input array do not matter.
  const d = doc(TWO_WEEK);
  const shuffled: OcrDocument = { ...d, words: [...d.words].reverse().map((w) => ({ ...w, confidence: 0.5 })) };
  assert.equal((await extractDoc(adapter(), shuffled)).sourceFingerprint, a.sourceFingerprint);
  // A changed cell changes the fingerprint.
  const edited: OcrDocument = { ...d, words: d.words.map((w, i) => (i === d.words.findIndex((x) => x.text === 'LD') ? { ...w, text: 'E' } : w)) };
  assert.notEqual((await extractDoc(adapter(), edited)).sourceFingerprint, a.sourceFingerprint);
});

test('malformed OCR documents, inputs, templates and contexts are rejected with typed errors', async () => {
  const a = adapter();
  const good = doc(TWO_WEEK);
  const bad: unknown[] = [
    { width: -1, height: 10, words: [] },
    { width: 10, height: 10, words: 'nope' },
    { width: 10, height: 10, words: [{ text: 'E', confidence: 2, bbox: { x0: 0, y0: 0, x1: 1, y1: 1 } }] },
    { width: 10, height: 10, words: [{ text: 'E', confidence: 0.9, bbox: { x0: 0, y0: 0, x1: Number.NaN, y1: 1 } }] },
    { width: 10, height: 10, words: [{ text: 'E', confidence: 0.9, bbox: { x0: 5, y0: 0, x1: 1, y1: 1 } }] },
    { width: 10, height: 10, words: [{ text: 'x'.repeat(201), confidence: 0.9, bbox: { x0: 0, y0: 0, x1: 1, y1: 1 } }] },
    { width: 10, height: 10, words: [{ text: 'E', confidence: 0.9, bbox: { x0: 0, y0: 0, x1: 1, y1: 1 }, role: 'admin' }] },
    { width: 10, height: 10, words: Array.from({ length: 20_001 }, () => ({ text: 'E', confidence: 0.9, bbox: { x0: 0, y0: 0, x1: 1, y1: 1 } })) },
    null,
  ];
  for (const document of bad) {
    const r = await a.extract({ kind: 'ocr', name: 'x', document } as RotaInput, SAM_TEMPLATE, SAM_CTX);
    assert.ok(!r.ok && r.error.code === 'invalid', JSON.stringify(document)?.slice(0, 80));
  }
  for (const input of [null, {}, { kind: 'csv', name: 'x' }]) {
    const r = await a.extract(input as unknown as RotaInput, SAM_TEMPLATE, SAM_CTX);
    assert.ok(!r.ok && r.error.code === 'invalid');
  }
  const ocrInput: RotaInput = { kind: 'ocr', name: 'x', document: good };
  for (const template of [
    { ...SAM_TEMPLATE, shared: true },
    { ...SAM_TEMPLATE, zone: 'Mars/Olympus' },
    { ...SAM_TEMPLATE, personAliases: [] },
    { ...SAM_TEMPLATE, codes: [...SAM_TEMPLATE.codes, { code: 'e', label: 'Dup', kind: 'shift' as const }] },
    { ...SAM_TEMPLATE, codes: [{ code: 'X', label: 'Bad', kind: 'shift' as const, start: '25:00' }] },
  ]) {
    const r = await a.extract(ocrInput, template as never, SAM_CTX);
    assert.ok(!r.ok && r.error.code === 'invalid', JSON.stringify(template).slice(0, 60));
  }
  for (const ctx of [{ calendarId: 'nope', now: SAM_CTX.now }, { calendarId: IDS.samWork, now: 'yesterday' }]) {
    const r = await a.extract(ocrInput, SAM_TEMPLATE, ctx);
    assert.ok(!r.ok && r.error.code === 'invalid');
  }
});

test('an empty OCR document gives an empty batch with a warning, not an error', async () => {
  const b = await extractDoc(adapter(), { width: 100, height: 100, words: [] });
  assert.deepEqual(b.shifts, []);
  assert.ok(codes(b).includes('other'));
});

test('PDFs without an injected PDF reader are a typed "not available" error; non-PDF bytes are rejected', async () => {
  const pdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj << >> endobj\n%%EOF');
  const r = await adapter().extract({ kind: 'pdf', name: 'rota.pdf', bytes: pdf }, SAM_TEMPLATE, SAM_CTX);
  assert.ok(!r.ok && r.error.code === 'invalid' && /not available in this build/.test(r.error.message));
  const notPdf = await adapter().extract({ kind: 'pdf', name: 'rota.pdf', bytes: new Uint8Array([1, 2, 3]) }, SAM_TEMPLATE, SAM_CTX);
  assert.ok(!notPdf.ok && /not a valid PDF/.test(notPdf.error.message));
});

/** A real (blank) PNG: the engine is faked, but the header must be readable. */
const PNG = encodePng({ width: 64, height: 32, data: new Uint8Array(64 * 32).fill(255) });
const HEADERLESS_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

test('images: rejected without an engine, validated by magic bytes, and fed through an injected engine', async () => {
  const noEngine = await adapter().extract({ kind: 'image', name: 'r.png', mimeType: 'image/png', bytes: PNG }, SAM_TEMPLATE, SAM_CTX);
  assert.ok(!noEngine.ok && noEngine.error.reason === 'engine_unavailable' && /not available/.test(noEngine.error.message));

  let calls = 0;
  const engine: OcrEngine = {
    name: 'fake',
    async recognize() {
      calls++;
      return { ok: true, value: doc(TWO_WEEK) };
    },
  };
  const a = adapter({ ocrEngine: engine });
  const mismatch = await a.extract({ kind: 'image', name: 'r.jpg', mimeType: 'image/jpeg', bytes: PNG }, SAM_TEMPLATE, SAM_CTX);
  assert.ok(!mismatch.ok && mismatch.error.code === 'invalid' && mismatch.error.reason === 'unsupported_type' && /does not match/.test(mismatch.error.message));
  const empty = await a.extract({ kind: 'image', name: 'r.png', mimeType: 'image/png', bytes: new Uint8Array() }, SAM_TEMPLATE, SAM_CTX);
  assert.ok(!empty.ok && empty.error.reason === 'unreadable_image');
  const gif = await a.extract({ kind: 'image', name: 'r.gif', mimeType: 'image/gif', bytes: new TextEncoder().encode('GIF89a....') }, SAM_TEMPLATE, SAM_CTX);
  assert.ok(!gif.ok && gif.error.reason === 'unsupported_type');
  const headerless = await a.extract({ kind: 'image', name: 'r.png', mimeType: 'image/png', bytes: HEADERLESS_PNG }, SAM_TEMPLATE, SAM_CTX);
  assert.ok(!headerless.ok && headerless.error.reason === 'unreadable_image', 'a PNG whose size cannot be read never reaches the engine');
  assert.equal(calls, 0, 'invalid files never reach the engine');

  const r = await a.extract({ kind: 'image', name: 'r.png', mimeType: 'image/png', bytes: PNG }, SAM_TEMPLATE, SAM_CTX);
  assert.ok(r.ok);
  assert.equal(r.value.shifts.length, 14);
  const again = await a.extract({ kind: 'image', name: 'other-name.png', mimeType: 'image/png', bytes: PNG }, SAM_TEMPLATE, SAM_CTX);
  assert.ok(again.ok && again.value.sourceFingerprint === r.value.sourceFingerprint);

  const throwing = adapter({ ocrEngine: { name: 'boom', recognize: async () => { throw new Error('secret rota text'); } } });
  const t = await throwing.extract({ kind: 'image', name: 'r.png', mimeType: 'image/png', bytes: PNG }, SAM_TEMPLATE, SAM_CTX);
  assert.ok(!t.ok && t.error.code === 'unknown' && t.error.reason === 'engine_failed' && !t.error.message.includes('secret'));
  const garbage = adapter({ ocrEngine: { name: 'junk', recognize: async () => ({ ok: true, value: { width: 0 } as unknown as OcrDocument }) } });
  const g = await garbage.extract({ kind: 'image', name: 'r.png', mimeType: 'image/png', bytes: PNG }, SAM_TEMPLATE, SAM_CTX);
  assert.ok(!g.ok);
});

test('more than 400 entries is a typed error, not a truncated batch', async () => {
  const blocks = Array.from({ length: 15 }, (_, w) => {
    const start = new Date(Date.UTC(2026, 11, 7 + w * 7));
    const days = Array.from({ length: 7 }, (_, i) => new Date(start.getTime() + i * 86_400_000));
    return {
      caption: `Week commencing ${start.getUTCDate()} ${['Dec', 'Jan', 'Feb', 'Mar'][start.getUTCMonth() === 11 ? 0 : start.getUTCMonth() + 1]} ${start.getUTCFullYear()}`,
      header: days.map((d) => `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`),
      rows: [{ label: 'SAM R.', cells: days.map(() => 'SP 06-07 / 08-09 / 10-11 / 12-13') }],
    };
  });
  const r = await adapter().extract({ kind: 'ocr', name: 'big', document: buildOcrDocument({ blocks }) }, SAM_TEMPLATE, SAM_CTX);
  assert.ok(!r.ok && r.error.code === 'invalid' && /more than 400/.test(r.error.message));
});
