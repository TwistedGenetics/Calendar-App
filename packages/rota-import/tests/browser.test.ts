// The in-app OCR path in Chrome: canvas decoder -> preprocessing -> WebAssembly Tesseract
// in a Web Worker -> extract, on a page served under a strict Content-Security-Policy
// (no 'unsafe-eval'; only 'wasm-unsafe-eval'), with every request answered from local
// files and any other request refused. Skips when Chrome is not installed.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { Browser } from 'playwright';
import { FIXTURE_NOW, IDS } from '@synclife/contracts/fixtures';
import type { DraftBatch } from '@synclife/contracts';
import { PHOTO_PRESETS } from '../fixtures/photo';
import { SAM_TEMPLATE } from '../fixtures/rotas';
import { VENDORED_TESSERACT } from '../src/index';
import { BENCH_FORMATS } from '../bench/formats';
import { score } from '../bench/metrics';
import { launchBrowser, renderPhoto } from '../bench/render';
import { bundleWorker, VENDOR } from '../scripts/bundle-worker';

const here = dirname(fileURLToPath(import.meta.url));
let browser: Browser | null | undefined;
after(async () => {
  if (browser) await browser.close();
});

const CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; img-src 'self' blob: data:";

test('Chrome: photo -> canvas decode -> preprocessing -> WebAssembly OCR in a worker -> DraftBatch, under a strict CSP', async (t) => {
  browser ??= await launchBrowser();
  if (!browser) return t.skip('Chrome not available');
  const harness = (
    await build({ entryPoints: [join(here, 'browser', 'harness.ts')], bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', tsconfig: join(here, '..', '..', '..', 'tsconfig.json') })
  ).outputFiles[0]!.text;
  const worker = await bundleWorker();
  const files: Record<string, { body: Buffer | string; type: string }> = {
    '/index.html': { body: '<!DOCTYPE html><html><head><meta charset="utf-8"><script src="/harness.js"></script></head><body>rota</body></html>', type: 'text/html' },
    '/harness.js': { body: harness, type: 'text/javascript' },
    '/ocr/rota-ocr-worker.js': { body: worker, type: 'text/javascript' },
  };
  for (const name of Object.keys(VENDORED_TESSERACT.files)) {
    files[`/ocr/${name}`] = { body: await readFile(join(VENDOR, name)), type: name.endsWith('.js') ? 'text/javascript' : name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream' };
  }
  const format = BENCH_FORMATS.find((f) => f.name === 'A-grid-two-week')!;
  const photo = await renderPhoto(browser, format.spec, format.style, PHOTO_PRESETS.moderate, 1.5, 85);

  const context = await browser.newContext();
  const refused: string[] = [];
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const f = url.origin === 'https://rota.test' ? files[url.pathname] : undefined;
    if (!f) {
      refused.push(url.href);
      return route.abort();
    }
    const headers: Record<string, string> = { 'content-type': f.type };
    if (f.type === 'text/html' || url.pathname.endsWith('worker.js')) headers['content-security-policy'] = CSP;
    return route.fulfill({ status: 200, headers, body: f.body });
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => errors.push(`console: ${m.text()}`));
  await page.goto('https://rota.test/index.html');
  const r = (await page.evaluate(
    ([b64, tpl, ctx]) => window.rotaTest(b64, 'image/jpeg', tpl, ctx),
    [Buffer.from(photo.bytes).toString('base64'), SAM_TEMPLATE, { calendarId: IDS.samWork, now: FIXTURE_NOW }] as const,
  )) as { ok: boolean; batch: DraftBatch; error?: unknown; ms: number; simd: string; report: { steps: string[] } | null };
  assert.ok(r.ok, JSON.stringify(r.error));
  const s = score(r.batch, format.truth);
  assert.equal(s.wrongValues, 0, JSON.stringify(s.wrong));
  assert.ok(s.exactEntries >= 12, `exact ${s.exactEntries}/14`);
  assert.ok(r.report?.steps.includes('paper rectified'));
  assert.equal(r.simd, 'tesseract-core-simd-lstm.js');
  const cdn = (await page.evaluate(() => window.rotaCdnRefused())) as { type: string; error?: { message: string } };
  assert.equal(cdn.type, 'init-error');
  assert.match(cdn.error!.message, /loaded from the app itself/);
  assert.deepEqual(refused, [], 'no request left the local origin');
  assert.deepEqual(errors, [], 'no page errors and no console output');
  t.diagnostic(`in-browser extract ${r.ms} ms, exact ${s.exactEntries}/14`);
  await context.close();
});
