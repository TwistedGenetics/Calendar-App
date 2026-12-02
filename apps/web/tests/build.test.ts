// PWA build variants (ADR-014): the default build ships on-device OCR from its own
// origin with 'wasm-unsafe-eval'; --no-ocr is the strict build. Uses a synthetic
// stand-in for apps/ui/dist so it runs before the UI is built. Browser behaviour
// of both variants is checked by scripts/verify-pwa.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { VENDORED_TESSERACT } from '@synclife/rota-import';
import { parseOcrMeta } from '@synclife/platform';
import { buildPwa } from '../scripts/build';
import { UI_ROOT } from '../src/ui-sources';

async function fakeUiDist(dir: string): Promise<string> {
  const ui = path.join(dir, 'ui');
  await mkdir(ui, { recursive: true });
  await copyFile(path.join(UI_ROOT, 'index.html'), path.join(ui, 'index.html'));
  await writeFile(path.join(ui, 'app.js'), '/* synthetic UI bundle */');
  await writeFile(path.join(ui, 'app.css'), ':root{--canvas:#101622}');
  return ui;
}

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

test('default build: OCR folder from the pinned vendor files, meta tag, wasm-unsafe-eval, not precached, listed for the verified runtime cache', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'synclife-web-build-'));
  try {
    const r = await buildPwa({ uiDist: await fakeUiDist(tmp), outDir: path.join(tmp, 'out'), quiet: true });
    assert.ok(r.ocr);
    const files = (await readdir(path.join(r.outDir, 'ocr'))).sort();
    assert.deepEqual(files, [
      'LICENSE-tesseract.js-core.txt',
      'THIRD-PARTY-NOTICES.txt',
      'eng.traineddata',
      'eng.traineddata.COPYRIGHT.txt',
      'rota-ocr-worker.js',
      'tesseract-core-simd-lstm.js',
      'tesseract-core-simd-lstm.wasm',
    ]);
    assert.ok(!files.some((f) => f.startsWith('tesseract-core-lstm')), 'baseline (non-SIMD) build not shipped');
    for (const name of ['tesseract-core-simd-lstm.js', 'tesseract-core-simd-lstm.wasm', 'eng.traineddata']) {
      assert.equal(sha(await readFile(path.join(r.outDir, 'ocr', name))), VENDORED_TESSERACT.files[name], name);
    }
    const html = await readFile(path.join(r.outDir, 'index.html'), 'utf8');
    const meta = html.match(/<meta name="synclife-ocr" content="([^"]+)" \/>/)?.[1];
    assert.deepEqual(parseOcrMeta(meta), { version: 1, path: './ocr/', builds: ['simd'] });
    assert.match(r.cspMeta, /script-src 'self' 'wasm-unsafe-eval';/);
    assert.match(r.cspHeader, /script-src 'self' 'wasm-unsafe-eval';.*worker-src 'self';/);
    assert.doesNotMatch(r.cspHeader, /'unsafe-eval'/);
    assert.ok(!r.precache.some((e) => e.url.includes('ocr')), 'never precached');
    assert.deepEqual(
      r.ocr.runtime.map((e) => e.url),
      ['./ocr/rota-ocr-worker.js', './ocr/tesseract-core-simd-lstm.js', './ocr/tesseract-core-simd-lstm.wasm', './ocr/eng.traineddata'],
    );
    for (const e of r.ocr.runtime) {
      const bytes = await readFile(path.join(r.outDir, e.url));
      assert.equal(e.integrity, `sha256-${createHash('sha256').update(bytes).digest('base64')}`, e.url);
    }
    const sw = await readFile(path.join(r.outDir, 'sw.js'), 'utf8');
    for (const e of r.ocr.runtime) assert.ok(sw.includes(e.integrity), `sw.js lists ${e.url}`);
    assert.ok(sw.includes(r.ocr.version));
    const headers = await readFile(path.join(r.outDir, '_headers'), 'utf8');
    assert.match(headers, /Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval';/);
    assert.match(headers, /\/ocr\/\*\n {2}Cache-Control: no-cache/);
    const notices = await readFile(path.join(r.outDir, 'ocr', 'THIRD-PARTY-NOTICES.txt'), 'utf8');
    assert.match(notices, /tesseract\.js-core 7\.0\.0 \(Apache-2\.0\)/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('--no-ocr: no folder, no meta tag, strict script-src; nothing about OCR in the worker', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'synclife-web-build-'));
  try {
    const r = await buildPwa({ uiDist: await fakeUiDist(tmp), outDir: path.join(tmp, 'out'), quiet: true, ocr: false });
    assert.equal(r.ocr, null);
    assert.equal(existsSync(path.join(r.outDir, 'ocr')), false);
    const html = await readFile(path.join(r.outDir, 'index.html'), 'utf8');
    assert.ok(!html.includes('synclife-ocr'));
    assert.match(r.cspMeta, /script-src 'self'; style-src/);
    assert.doesNotMatch(r.cspMeta + r.cspHeader, /wasm-unsafe-eval|unsafe-eval/);
    const headers = await readFile(path.join(r.outDir, '_headers'), 'utf8');
    assert.doesNotMatch(headers, /\/ocr\//);
    assert.doesNotMatch(await readFile(path.join(r.outDir, 'sw.js'), 'utf8'), /\.\/ocr\//);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
