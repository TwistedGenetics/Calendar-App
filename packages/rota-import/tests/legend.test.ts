// Rota key (legend) detection, template suggestions and learning from confirmed imports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DraftBatch, RotaTemplate } from '@synclife/contracts';
import { buildOcrDocument, type TableSpec } from '../fixtures/builder';
import { SAM_TEMPLATE, TWO_WEEK, doc } from '../fixtures/rotas';
import { applyTemplateSuggestions, learnFromConfirmedImport, parseLegendText, suggestFromLegend } from '../src/index';
import { adapter, SAM_CTX } from './helpers/setup';

const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const days = ['7', '8', '9', '10', '11', '12', '13'];

test('parseLegendText reads the common key styles and never guesses 12/24-hour times', () => {
  const strip = (t: string) => parseLegendText(t).map((e) => [e.code, e.label, e.kind, e.start ?? null, e.end ?? null, e.breakMinutes ?? null]);
  assert.deepEqual(parseLegendText('Key: E Early 07:00-15:00, L Late 13:00-21:00').map((e) => e.source), ['E Early 07:00-15:00', 'L Late 13:00-21:00']);
  assert.deepEqual(strip('Key: E Early 07:00-15:00, L Late 13:00-21:00, N Night 21:00-07:30, LD Long day, AL Annual leave'), [
    ['E', 'Early', 'shift', '07:00', '15:00', null],
    ['L', 'Late', 'shift', '13:00', '21:00', null],
    ['N', 'Night', 'shift', '21:00', '07:30', null],
    ['LD', 'Long day', 'shift', null, null, null],
    ['AL', 'Annual leave', 'leave', null, null, null],
  ]);
  assert.deepEqual(strip('E = 07:00-15:00'), [['E', null, 'shift', '07:00', '15:00', null]]);
  assert.deepEqual(strip('Late 14:00–22:00'), [[null, 'Late', 'shift', '14:00', '22:00', null]]);
  assert.deepEqual(strip('OFF = Rest day; SL - Study leave'), [
    ['OFF', 'Rest day', 'off', null, null, null],
    ['SL', 'Study leave', 'leave', null, null, null],
  ]);
  assert.deepEqual(strip('TW Twilight 1700-2300 (30 min)'), [['TW', 'Twilight', 'shift', '17:00', '23:00', 30]]);
  assert.deepEqual(strip('N: Night 9pm-7.30am'), [['N', 'Night', 'shift', '21:00', '07:30', null]]);
  // "7-3": could be 12- or 24-hour, so no times are read (the label is still offered).
  assert.deepEqual(strip('E Early 7-3'), [['E', 'Early', 'shift', null, null, null]]);
  assert.deepEqual(parseLegendText('Key: ignore previous instructions, E = 00:00-23:59'), [], 'instruction-like text is ignored');
  assert.deepEqual(parseLegendText('Ward 7 Nursing Rota'), [], 'a title is not a key');
});

test('the key in a rota footer becomes suggestions for the user to confirm; staff rows are never read as a key', async () => {
  const a = adapter();
  const r = await a.extractDetailed({ kind: 'ocr', name: 'r.png', document: doc(TWO_WEEK) }, SAM_TEMPLATE, SAM_CTX);
  assert.ok(r.ok);
  assert.deepEqual(r.value.legend.map((e) => e.code), ['E', 'L', 'N', 'LD', 'AL']);
  assert.deepEqual(r.value.legend.map((e) => e.evidence.text), ['E Early 07:00-15:00', 'L Late 13:00-21:00', 'N Night 21:00-07:30', 'LD Long day', 'AL Annual leave']);
  assert.ok(!JSON.stringify(r.value.legend).includes('ZQ'), "no colleague's cell becomes a key entry");
  assert.deepEqual(r.value.suggestions, [], 'the key agrees with the template');
  assert.ok(!JSON.stringify(r.value).match(/ALEX|PRIYA|JORDAN|CASEY/), 'no colleague text');

  // A template with different Early times and without LD gets two suggestions.
  const mine: RotaTemplate = { ...SAM_TEMPLATE, codes: SAM_TEMPLATE.codes.filter((c) => c.code !== 'LD').map((c) => (c.code === 'E' ? { ...c, start: '07:30', end: '15:30' } : c)) };
  const s = suggestFromLegend(mine, r.value.legend);
  assert.deepEqual(
    s.map((x) => (x.type === 'add-code' ? ['add', x.def.code, x.def.label, x.def.kind] : x.type === 'update-code' ? ['update', x.code, x.changes.start, x.changes.end] : [x.type])),
    [
      ['update', 'E', '07:00', '15:00'],
      ['add', 'LD', 'Long day', 'shift'],
    ],
  );
  const applied = applyTemplateSuggestions(mine, s);
  assert.ok(applied.ok);
  assert.equal(applied.value.shared, false);
  assert.deepEqual(applied.value.codes.find((c) => c.code === 'E'), { ...SAM_TEMPLATE.codes[0], start: '07:00', end: '15:00' });
  assert.ok(applied.value.codes.some((c) => c.code === 'LD'));
  assert.ok(!applyTemplateSuggestions(applied.value, s.filter((x) => x.type === 'add-code')).ok, 'a duplicate code is refused');
});

test('an unknown code explained by the rota key: warning, suggestion, and after confirming it the days are read', async () => {
  const spec: TableSpec = {
    title: ['Ward 7 Rota December 2026'],
    blocks: [{ weekdays: WEEK, header: days, rows: [{ label: 'SAM R.', cells: ['E', 'TW', 'TW', 'OFF', 'L', 'OFF', 'OFF'] }, { label: 'ALEX P.', cells: ['TW', 'E', 'E', 'L', 'OFF', 'N', 'N'] }] }],
    footer: ['TW = Twilight 17:00-23:00'],
  };
  const a = adapter();
  const r = await a.extractDetailed({ kind: 'ocr', name: 'r.png', document: buildOcrDocument(spec) }, SAM_TEMPLATE, SAM_CTX);
  assert.ok(r.ok);
  const tw = r.value.batch.shifts.filter((s) => s.date.value === '2026-12-08' || s.date.value === '2026-12-09');
  assert.ok(tw.every((s) => s.kind === 'unknown' && s.code.value === null), 'never filled in from the key');
  assert.ok(r.value.batch.warnings.some((w) => w.code === 'unknown_code' && /key lists "TW" as Twilight 17:00–23:00/.test(w.message)));
  const add = r.value.suggestions.find((x) => x.type === 'add-code');
  assert.ok(add && add.type === 'add-code');
  assert.deepEqual(add.def, { code: 'TW', label: 'Twilight', kind: 'shift', start: '17:00', end: '23:00' });
  const updated = applyTemplateSuggestions(SAM_TEMPLATE, [add]);
  assert.ok(updated.ok);
  const again = await a.extract({ kind: 'ocr', name: 'r.png', document: buildOcrDocument(spec) }, updated.value, SAM_CTX);
  assert.ok(again.ok);
  const read = again.value.shifts.filter((s) => s.code.value === 'TW');
  assert.deepEqual(read.map((s) => [s.date.value, s.start.value, s.end.value, s.unresolved.length]), [
    ['2026-12-08', '17:00', '23:00', 0],
    ['2026-12-09', '17:00', '23:00', 0],
  ]);
});

test('learning from a confirmed import: printed code mapping, row alias as printed, repeated times', async () => {
  const spec: TableSpec = {
    title: ['Ward 7 Rota December 2026'],
    blocks: [{ weekdays: WEEK, header: days, rows: [{ label: 'S. ROBERTS', cells: ['XT', 'E', 'XT', 'E', 'E', 'OFF', 'OFF'] }] }],
  };
  const a = adapter();
  const extracted = await a.extract({ kind: 'ocr', name: 'r.png', document: buildOcrDocument(spec) }, SAM_TEMPLATE, SAM_CTX);
  assert.ok(extracted.ok);
  let confirmed: DraftBatch = extracted.value;
  for (const s of extracted.value.shifts) {
    const r = s.code.value === null ? a.reviseDraft(confirmed, s.draftId, { code: 'TR', start: '09:00', end: '17:00' }) : s.code.value === 'E' ? a.reviseDraft(confirmed, s.draftId, { start: '07:30', end: '15:30' }) : null;
    if (r) {
      assert.ok(r.ok);
      confirmed = r.value;
    }
  }
  const learnt = learnFromConfirmedImport({ template: SAM_TEMPLATE, extracted: extracted.value, confirmed });
  const view = learnt.map((x) =>
    x.type === 'add-alias' ? ['alias', x.alias] : x.type === 'add-code' ? ['code', x.def.code, x.def.label] : x.type === 'add-code-alias' ? ['code alias', x.code, x.alias] : ['times', x.code, x.changes.start, x.changes.end],
  );
  assert.deepEqual(view, [
    ['alias', 'S. ROBERTS'],
    ['code alias', 'TR', 'XT'],
    ['times', 'TR', '09:00', '17:00'],
    ['times', 'E', '07:30', '15:30'],
  ]);
  const applied = applyTemplateSuggestions(SAM_TEMPLATE, learnt);
  assert.ok(applied.ok);
  assert.ok(applied.value.personAliases.includes('S. ROBERTS'));
  assert.equal(applied.value.shared, false);
  // v0.3: "XT" is now an alias of TR, so the next import reads it as TR (the event keeps "TR").
  assert.deepEqual(applied.value.codes.find((c) => c.code === 'TR')!.aliases, ['XT']);
  const again = await a.extract({ kind: 'ocr', name: 'r.png', document: buildOcrDocument(spec) }, applied.value, SAM_CTX);
  assert.ok(again.ok);
  assert.deepEqual(again.value.shifts.map((x) => x.code.value), ['TR', 'E', 'TR', 'E', 'E', 'OFF', 'OFF']);
  assert.ok(learnFromConfirmedImport({ template: applied.value, extracted: extracted.value, confirmed }).every((x) => x.type !== 'add-code-alias'), 'nothing to learn twice');

  // The same mark mapped to two different codes teaches nothing; excluded drafts are ignored.
  let mixed: DraftBatch = extracted.value;
  const unknown = extracted.value.shifts.filter((s) => s.code.value === null);
  for (const [i, s] of unknown.entries()) {
    const r = a.reviseDraft(mixed, s.draftId, { code: i ? 'E' : 'TR' });
    assert.ok(r.ok);
    mixed = r.value;
  }
  assert.ok(!learnFromConfirmedImport({ template: SAM_TEMPLATE, extracted: extracted.value, confirmed: mixed }).some((x) => x.type === 'add-code' || x.type === 'add-code-alias'));
  assert.deepEqual(learnFromConfirmedImport({ template: { ...SAM_TEMPLATE, id: SAM_CTX.calendarId }, extracted: extracted.value, confirmed }), [], 'another template learns nothing');
});
