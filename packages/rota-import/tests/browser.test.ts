// The in-app OCR path in Chrome: canvas decoder -> preprocessing -> WebAssembly Tesseract
// in a Web Worker -> extract, on a page served under a strict Content-Security-Policy
// (no 'unsafe-eval'; only 'wasm-unsafe-eval'), with every request answered from local
// files and any other request refused. Chrome and the vendored engine are mandatory tools.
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
import { encodePng, VENDORED_TESSERACT } from '../src/index';
import { BENCH_FORMATS } from '../bench/formats';
import { score } from '../bench/metrics';
import { renderPhoto } from '../bench/render';
import { chrome, closeChrome, needTools } from './helpers/tools';
import { bundleWorker, VENDOR } from '../scripts/bundle-worker';

const here = dirname(fileURLToPath(import.meta.url));
after(closeChrome);

const CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; img-src 'self' blob: data:";

async function servedFiles(): Promise<Record<string, { body: Buffer | string; type: string }>> {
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
  return files;
}

async function openApp(browser: Browser, files: Record<string, { body: Buffer | string; type: string }>) {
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
  return { context, page, refused, errors };
}

test('Chrome: photo -> canvas decode -> preprocessing -> WebAssembly OCR in a worker -> DraftBatch, under a strict CSP', async (t) => {
  if (!(await needTools(t, 'chrome', 'wasm'))) return;
  const browser = (await chrome())!;
  const files = await servedFiles();
  const format = BENCH_FORMATS.find((f) => f.name === 'A-grid-two-week')!;
  const photo = await renderPhoto(browser, format.spec, format.style, PHOTO_PRESETS.moderate, 1.5, 85);
  const { context, page, refused, errors } = await openApp(browser, files);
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

test('Chrome: the real canvas decoder refuses bombs before decoding, scales big photos inside the browser, and times out', async (t) => {
  if (!(await needTools(t, 'chrome', 'wasm'))) return;
  const browser = (await chrome())!;
  const { context, page, errors } = await openApp(browser, await servedFiles());
  const decode = (source: { b64?: string; synthetic?: { width: number; height: number } }, mime: string, options: Record<string, unknown>) =>
    page.evaluate(([s, m, o]) => window.rotaDecode(s, m, o), [source, mime, options] as const) as Promise<{ ok: boolean; reason?: string; width?: number; height?: number; calls: number }>;
  // A PNG whose header claims 30000 x 30000 pixels (900 megapixels).
  const small = encodePng({ width: 32, height: 32, data: new Uint8Array(32 * 32).fill(255) });
  const bomb = small.slice();
  new DataView(bomb.buffer).setUint32(16, 30_000);
  new DataView(bomb.buffer).setUint32(20, 30_000);
  const refused = await decode({ b64: Buffer.from(bomb).toString('base64') }, 'image/png', {});
  assert.deepEqual([refused.ok, refused.reason, refused.calls], [false, 'image_too_large', 0]);
  // A 24-megapixel photo with a 4-megapixel budget: decoded and reduced inside the browser.
  const big = await decode({ synthetic: { width: 6000, height: 4000 } }, 'image/png', { maxPixels: 4_000_000 });
  assert.ok(big.ok, JSON.stringify(big));
  assert.ok(big.width! * big.height! <= 4_000_000 && Math.abs(big.width! / big.height! - 1.5) < 0.01, `${big.width}x${big.height}`);
  assert.equal(big.calls, 2, 'decode, then a browser-side resize');
  // The same photo with a 1 ms decode budget.
  const slow = await decode({ synthetic: { width: 6000, height: 4000 } }, 'image/png', { maxPixels: 4_000_000, timeoutMs: 1 });
  assert.deepEqual([slow.ok, slow.reason], [false, 'timeout']);
  assert.deepEqual(errors, []);
  await context.close();
});

interface Measured {
  ok: boolean;
  reason: string | null;
  batch: DraftBatch | null;
  ms: number;
  longTasks: number;
  maxLongTask: number;
  totalLongTask: number;
  cancelLatency: number | null;
  cancelFromRequest: number | null;
}

test('Chrome (ISS-050): a phone-sized photo is prepared in a worker; main-thread long tasks before/after; cancel latency', async (t) => {
  if (!(await needTools(t, 'chrome', 'wasm'))) return;
  const browser = (await chrome())!;
  const format = BENCH_FORMATS.find((f) => f.name === 'B-weekly-blocks-rollover')!;
  // 4032 x 3024 (12 megapixels), like a phone camera.
  const photo = await renderPhoto(browser, format.spec, format.style, PHOTO_PRESETS.moderate, 2, 85, '', { width: 2016, height: 1512 });
  assert.deepEqual([photo.width, photo.height], [4032, 3024]);
  const { context, page, refused, errors } = await openApp(browser, await servedFiles());
  const b64 = Buffer.from(photo.bytes).toString('base64');
  const measure = (mode: 'main' | 'worker' | 'blocked', cancelAfterMs?: number) =>
    page.evaluate(([b, m, tpl, ctx, c]) => window.rotaMeasure(b, 'image/jpeg', m, tpl, ctx, c ?? undefined), [b64, mode, SAM_TEMPLATE, { calendarId: IDS.samWork, now: FIXTURE_NOW }, cancelAfterMs ?? null] as const) as Promise<Measured>;
  await measure('worker'); // warm-up: worker start, WebAssembly and language data
  const main = await measure('main');
  const worker = await measure('worker');
  assert.ok(main.ok && worker.ok, JSON.stringify([main.reason, worker.reason]));
  const sMain = score(main.batch!, format.truth);
  const sWorker = score(worker.batch!, format.truth);
  assert.deepEqual([sWorker.exactEntries, sWorker.wrongValues], [sMain.exactEntries, sMain.wrongValues], 'same reading on and off the main thread');
  assert.equal(sWorker.wrongValues, 0);
  assert.ok(worker.maxLongTask < 100, `worker: longest main-thread task ${worker.maxLongTask} ms`);
  assert.ok(worker.totalLongTask * 5 < main.totalLongTask, `worker ${worker.totalLongTask} ms of long tasks vs main ${main.totalLongTask} ms`);
  // Cancel while the worker is preparing the photo.
  const cancel = await measure('worker', 150);
  assert.equal(cancel.reason, 'cancelled');
  assert.ok(cancel.cancelLatency! <= 100, `cancel took ${cancel.cancelLatency} ms`);
  const cancelMain = await measure('main', 150);
  assert.equal(cancelMain.reason, 'cancelled');
  // No worker allowed: the browser preparer falls back to the main thread and reads the same.
  const blocked = await measure('blocked');
  assert.ok(blocked.ok, String(blocked.reason));
  assert.deepEqual([score(blocked.batch!, format.truth).exactEntries, score(blocked.batch!, format.truth).wrongValues], [sMain.exactEntries, 0]);
  t.diagnostic(
    `ISS-050 12 MP photo: main thread ${main.ms} ms total, ${main.longTasks} long tasks, longest ${main.maxLongTask} ms, sum ${main.totalLongTask} ms; ` +
      `worker ${worker.ms} ms total, ${worker.longTasks} long tasks, longest ${worker.maxLongTask} ms, sum ${worker.totalLongTask} ms; ` +
      `exact ${sWorker.exactEntries}/${sWorker.truthEntries} both ways; cancel (worker) ${cancel.cancelLatency} ms after abort(), ${cancel.cancelFromRequest} ms after the requested time; ` +
      `cancel (main) ${cancelMain.cancelLatency} ms after abort(), ${cancelMain.cancelFromRequest} ms after the requested time; ` +
      `no worker allowed: fell back to the main thread, ${blocked.ms} ms, longest task ${blocked.maxLongTask} ms`,
  );
  assert.deepEqual(refused, []);
  assert.deepEqual(errors, []);
  await context.close();
});
