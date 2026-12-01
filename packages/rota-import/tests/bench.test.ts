// Sanity checks for the OCR benchmark harness (no OCR involved): ground truth comes
// from the structured schedule, so a perfect OCR document must score 100%, and the
// metrics must penalise wrong values and count unknowns as misses, not errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOcrDocument, renderHtml } from '../fixtures/builder';
import { BENCH_FORMATS } from '../bench/formats';
import { score } from '../bench/metrics';
import { adapter, extractDoc } from './helpers/setup';

test('each benchmark format extracts perfectly from a perfect OCR document', async () => {
  assert.equal(BENCH_FORMATS.length, 3);
  for (const f of BENCH_FORMATS) {
    const b = await extractDoc(adapter(), buildOcrDocument(f.spec));
    const s = score(b, f.truth);
    assert.equal(s.exactEntries, s.truthEntries, f.name);
    assert.equal(s.wrongValues, 0, f.name);
    assert.equal(s.importableAsIs, s.truthEntries, f.name);
    for (const field of Object.values(s.fields)) assert.deepEqual([field.precision, field.recall], [1, 1], f.name);
    const html = renderHtml(f.spec, f.style);
    assert.ok(!/<script/i.test(html) && !/https?:/.test(html), 'renderer output is static and offline');
  }
});

test('metrics: wrong values are counted as errors; unknown values as misses', async () => {
  const f = BENCH_FORMATS[0]!;
  const b = await extractDoc(adapter(), buildOcrDocument(f.spec));
  const wrong = structuredClone(b);
  wrong.shifts[0]!.code.value = 'L';
  const s1 = score(wrong, f.truth);
  assert.equal(s1.wrongValues, 1);
  assert.equal(s1.fields.code.fp, 1);
  assert.deepEqual(s1.wrong, [{ date: f.truth[0]!.date, field: 'code', predicted: 'L', truth: 'E' }]);
  const unknown = structuredClone(b);
  unknown.shifts[1]!.date.value = null;
  const s2 = score(unknown, f.truth);
  assert.equal(s2.wrongValues, 0);
  assert.equal(s2.fields.date.fn, 1);
  assert.equal(s2.fields.code.tp, f.truth.length, 'other fields of the undated draft still count');
});
