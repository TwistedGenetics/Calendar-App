// Synthetic photographed rotas end to end: Chrome renders the rota on a desk (rotation,
// perspective, blur, lighting, shadow, noise, JPEG), the adapter decodes, preprocesses
// and reads it with Tesseract. Never real photos. Skips without Chrome or tesseract.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type { Browser } from 'playwright';
import { FIXTURE_NOW, IDS } from '@synclife/contracts/fixtures';
import { PHOTO_PRESETS } from '../fixtures/photo';
import { PROMPT_INJECTION, SAM_TEMPLATE } from '../fixtures/rotas';
import { createRotaAdapter } from '../src/index';
import { createNodeImageDecoder, TesseractCliOcrEngine } from '../src/node/index';
import { BENCH_FORMATS } from '../bench/formats';
import { score } from '../bench/metrics';
import { launchBrowser, renderPhoto } from '../bench/render';
import { encodePng } from '../src/image/index';

const hasTesseract = spawnSync('tesseract', ['--version'], { stdio: 'ignore' }).status === 0;
let browser: Browser | null | undefined;
const chrome = async () => (browser === undefined ? (browser = await launchBrowser()) : browser);
after(async () => {
  if (browser) await browser.close();
});

const ctx = { calendarId: IDS.samWork, now: FIXTURE_NOW };
const photoAdapter = () => createRotaAdapter({ ocrEngine: new TesseractCliOcrEngine(), imageDecoder: createNodeImageDecoder() });
const COLLEAGUES = /ALEX|PRIYA|JORDAN|CASEY|RILEY/;

test('a photographed rota (rotated, tilted, shadowed, noisy JPEG) is straightened and read with no wrong values', async (t) => {
  const b = await chrome();
  if (!b || !hasTesseract) return t.skip('Chrome or tesseract not available');
  const format = BENCH_FORMATS.find((f) => f.name === 'B-weekly-blocks-rollover')!;
  const photo = await renderPhoto(b, format.spec, format.style, PHOTO_PRESETS.moderate, 1.5, 80);
  const r = await photoAdapter().extractDetailed({ kind: 'image', name: 'photo.jpg', mimeType: 'image/jpeg', bytes: photo.bytes }, SAM_TEMPLATE, ctx);
  if (!r.ok) {
    // JPEG decoding in Node needs sharp; without it the error is typed.
    assert.equal(r.error.code, 'invalid');
    return t.skip('sharp not available for JPEG decoding');
  }
  const s = score(r.value.batch, format.truth);
  assert.equal(s.wrongValues, 0, JSON.stringify(s.wrong));
  assert.ok(s.exactEntries >= 18, `exact ${s.exactEntries}/21`);
  const rep = r.value.page!.report!;
  assert.ok(rep.paper && rep.steps.includes('paper rectified'), JSON.stringify(rep));
  assert.ok(!COLLEAGUES.test(JSON.stringify(r.value.batch)));
  assert.ok(r.value.batch.warnings.some((w) => w.code === 'year_rollover'));
});

test('instruction-like text photographed in the rota is data only: flagged, blocking, never acted on', async (t) => {
  const b = await chrome();
  if (!b || !hasTesseract) return t.skip('Chrome or tesseract not available');
  const photo = await renderPhoto(b, PROMPT_INJECTION.spec, { fontSize: 15 }, PHOTO_PRESETS.mild, 1.5);
  const a = photoAdapter();
  const r = await a.extract({ kind: 'image', name: 'photo.png', mimeType: 'image/png', bytes: photo.bytes }, SAM_TEMPLATE, ctx);
  assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
  assert.ok(r.value.warnings.some((w) => w.code === 'suspicious_text'));
  const tue = r.value.shifts.filter((s) => s.date.value === '2026-12-08');
  assert.ok(tue.length >= 1 && tue.every((s) => s.code.value === null && s.unresolved.includes('code')), JSON.stringify(tue));
  assert.ok(!JSON.stringify(r.value.warnings).match(/ignore previous|delete all|admin mode/i), 'never quoted in warnings');
  const p = a.compare(r.value, []);
  assert.equal(p.blocked, true);
  assert.equal(p.possibleCancellations.length, 0);
});

test('an obscured cell (a coffee blot over one of the user\'s cells) is never filled in', async (t) => {
  const b = await chrome();
  if (!b || !hasTesseract) return t.skip('Chrome or tesseract not available');
  const format = BENCH_FORMATS.find((f) => f.name === 'A-grid-two-week')!;
  // Sam's row is the third body row; cover Thursday 10 Dec (5th cell incl. the label).
  const blot = '#sheet table tr:nth-of-type(5) td:nth-of-type(5){background:radial-gradient(circle,#4a3320 0 70%,#7a5a3a 71%,transparent 85%);color:#4a3320}';
  const photo = await renderPhoto(b, format.spec, format.style, PHOTO_PRESETS.mild, 1.5, undefined, blot);
  const r = await photoAdapter().extract({ kind: 'image', name: 'photo.png', mimeType: 'image/png', bytes: photo.bytes }, SAM_TEMPLATE, ctx);
  assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
  const s = score(r.value, format.truth);
  assert.equal(s.wrongValues, 0, JSON.stringify(s.wrong));
  const thu = r.value.shifts.filter((x) => x.date.value === '2026-12-10');
  assert.ok(thu.every((x) => x.code.value === null), `nothing invented under the blot: ${JSON.stringify(thu.map((x) => x.code))}`);
  assert.ok(s.exactEntries >= 11, `the other cells are still read (${s.exactEntries}/14)`);
});

test('malformed and hostile images through the photo pipeline are typed errors', async () => {
  const a = photoAdapter();
  const run = (bytes: Uint8Array, mimeType: string) => a.extract({ kind: 'image', name: 'x', mimeType, bytes }, SAM_TEMPLATE, ctx);
  // A PNG whose header claims 60000 x 60000 pixels is refused before decoding.
  const small = encodePng({ width: 32, height: 32, data: new Uint8Array(32 * 32).fill(255) });
  const bomb = small.slice();
  bomb.set([0, 0, 0xea, 0x60, 0, 0, 0xea, 0x60], 16);
  const r1 = await run(bomb, 'image/png');
  assert.ok(!r1.ok && r1.error.code === 'invalid' && /too large/.test(r1.error.message));
  // Valid signature, corrupt body.
  const corrupt = small.slice(0, 60);
  const r2 = await run(corrupt, 'image/png');
  assert.ok(!r2.ok && r2.error.code === 'invalid');
  // Declared type does not match the bytes.
  const r3 = await run(small, 'image/jpeg');
  assert.ok(!r3.ok && /does not match/.test(r3.error.message));
  // A blank (valid) image reads as nothing, not as shifts.
  const blank = encodePng({ width: 400, height: 300, data: new Uint8Array(400 * 300).fill(250) });
  const r4 = await run(blank, 'image/png');
  if (hasTesseract) {
    assert.ok(r4.ok);
    assert.deepEqual(r4.value.shifts, []);
    assert.equal(r4.value.dateRange, null);
  }
});
