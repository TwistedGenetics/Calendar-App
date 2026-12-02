// Browser-safety, privacy and Node-engine boundaries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseTesseractTsv, TesseractCliOcrEngine } from '../src/node/index';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', 'src');
// Every browser-safe source file, including src/image and src/engines; src/node is Node-only.
const browserFiles = readdirSync(src, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.ts') && !f.startsWith('node'))
  .map((f) => join(src, f));

test('browser-safe source imports no Node built-ins, does no I/O or network, and never logs', () => {
  assert.ok(browserFiles.length >= 30);
  for (const file of browserFiles) {
    const code = readFileSync(file, 'utf8');
    const name = file.slice(src.length + 1);
    assert.ok(!/from\s+['"](node:|fs|path|os|child_process|crypto|http|https|net)['"]/.test(code), `${name} imports a Node module`);
    assert.ok(!/\brequire\s*\(/.test(code), `${name} uses require`);
    assert.ok(!/from\s+['"](\.\.?\/)+node/.test(code), `${name} imports the Node-only engine`);
    assert.ok(!/\bconsole\./.test(code), `${name} logs (rota content must never be logged)`);
    assert.ok(!/\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\s*\(/.test(code), `${name} makes network calls`);
    assert.ok(!/\b(eval|Function)\s*\(/.test(code), `${name} evaluates code`);
  }
});

test('the package entry bundles for the browser with esbuild (no Node polyfills needed)', async () => {
  const esbuild = await import('esbuild');
  const result = await esbuild.build({
    entryPoints: [join(src, 'index.ts')],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    write: false,
    logLevel: 'silent',
    tsconfig: join(here, '..', '..', '..', 'tsconfig.json'),
  });
  assert.equal(result.errors.length, 0);
  const out = result.outputFiles[0]!.text;
  assert.ok(!/child_process|node:fs/.test(out));
});

const TSV = [
  'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
  '1\t1\t0\t0\t0\t0\t0\t0\t800\t400\t-1\t',
  '2\t1\t1\t0\t0\t0\t10\t10\t300\t20\t-1\t',
  '5\t1\t1\t1\t1\t1\t24\t30\t48\t14\t96.5\tSAM',
  '5\t1\t1\t1\t1\t2\t78\t30\t20\t14\t91.0\tR.',
  '5\t1\t1\t1\t1\t3\t200\t30\t12\t14\t42.25\tE',
  '5\t1\t1\t1\t1\t4\t300\t30\t12\t14\t-1\t ',
  '5\t1\t1\t1\t1\t5\t320\t30\t12\t14\t88\t',
].join('\n');

test('Tesseract TSV is parsed into a validated OcrDocument', () => {
  const r = parseTesseractTsv(TSV);
  assert.ok(r.ok);
  assert.deepEqual(r.value, {
    width: 800,
    height: 400,
    words: [
      { text: 'SAM', confidence: 0.965, bbox: { x0: 24, y0: 30, x1: 72, y1: 44 } },
      { text: 'R.', confidence: 0.91, bbox: { x0: 78, y0: 30, x1: 98, y1: 44 } },
      { text: 'E', confidence: 0.4225, bbox: { x0: 200, y0: 30, x1: 212, y1: 44 } },
    ],
  });
  assert.ok(!parseTesseractTsv('not tsv').ok);
});

const hasTesseract = spawnSync('tesseract', ['--version'], { stdio: 'ignore' }).status === 0;

test('TesseractCliOcrEngine: version, and malformed images fail cleanly', { skip: !hasTesseract && 'tesseract binary not installed' }, async () => {
  const engine = new TesseractCliOcrEngine();
  assert.match((await engine.version()) ?? '', /^\d+\.\d+/);
  const notImage = await engine.recognize({ bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/png' });
  assert.ok(!notImage.ok && notImage.error.code === 'invalid');
  // Valid PNG signature, corrupt body: the binary fails and the engine returns a typed error.
  const corrupt = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]);
  const r = await engine.recognize({ bytes: corrupt, mimeType: 'image/png' });
  assert.ok(!r.ok);
  assert.ok(!r.ok && r.error.message === 'Text recognition failed.');
});

test('a missing Tesseract binary is a typed error, not a crash', async () => {
  const engine = new TesseractCliOcrEngine({ binary: join(here, 'definitely-not-tesseract') });
  assert.ok(!existsSync(join(here, 'definitely-not-tesseract')));
  assert.equal(await engine.version(), null);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const r = await engine.recognize({ bytes: png, mimeType: 'image/png' });
  assert.ok(!r.ok && r.error.code === 'unknown');
});
