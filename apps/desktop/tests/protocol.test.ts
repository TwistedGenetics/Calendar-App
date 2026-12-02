import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createAppProtocolHandler, resolveAppAsset } from '../src/protocol';

const ROOT = path.resolve('/opt/synclife/dist/ui');

test('resolves app assets inside the root', () => {
  assert.deepEqual(resolveAppAsset(ROOT, 'app://synclife/index.html'), {
    ok: true,
    filePath: path.join(ROOT, 'index.html'),
    contentType: 'text/html; charset=utf-8',
  });
  const root = resolveAppAsset(ROOT, 'app://synclife/');
  assert.ok(root.ok && root.filePath === path.join(ROOT, 'index.html'));
  const js = resolveAppAsset(ROOT, 'app://synclife/app.js?v=1#x');
  assert.ok(js.ok && js.contentType.startsWith('text/javascript'));
  const nested = resolveAppAsset(ROOT, 'app://synclife/assets/icon%20small.png');
  assert.ok(nested.ok && nested.filePath === path.join(ROOT, 'assets', 'icon small.png'));
});

test('blocks path traversal and other escapes', () => {
  const cases: [string, number][] = [
    ['app://synclife/..%2f..%2fetc%2fpasswd', 403],
    ['app://synclife/assets/..%2F..%2Fsecret.js', 403],
    ['app://synclife/..%5c..%5cwindows.html', 400],
    ['app://synclife/a%00.html', 400],
    ['app://synclife/%E0%A4%A', 400],
    ['app://synclife/.env', 403],
    ['app://synclife/assets/.DS_Store', 403],
    ['app://evil/index.html', 403],
    ['app://synclife:99/index.html', 403],
    ['app://user:pw@synclife/index.html', 403],
    ['file:///etc/passwd', 403],
    ['not a url', 400],
    ['app://synclife/app.exe', 404],
    ['app://synclife/assets/', 404],
  ];
  for (const [url, status] of cases) {
    assert.deepEqual(resolveAppAsset(ROOT, url), { ok: false, status }, url);
  }
  // Dot segments the URL parser removes still land inside the root.
  for (const url of ['app://synclife/../../etc/passwd.html', 'app://synclife/%2e%2e/%2e%2e/etc/passwd.html']) {
    const collapsed = resolveAppAsset(ROOT, url);
    assert.ok(!collapsed.ok || collapsed.filePath.startsWith(ROOT + path.sep), JSON.stringify(collapsed));
  }
});

test('handler serves files with security headers and maps errors', async () => {
  const files = new Map([[path.join(ROOT, 'index.html'), new TextEncoder().encode('<!doctype html>')]]);
  const reads: string[] = [];
  const handler = createAppProtocolHandler({
    rootDir: ROOT,
    csp: "default-src 'none'",
    readFile: async (p) => {
      reads.push(p);
      const data = files.get(p);
      if (!data) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return data;
    },
  });
  const ok = await handler({ url: 'app://synclife/index.html', method: 'GET' });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(ok.headers.get('content-security-policy'), "default-src 'none'");
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await ok.text(), '<!doctype html>');

  const head = await handler({ url: 'app://synclife/index.html', method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');

  assert.equal((await handler({ url: 'app://synclife/missing.js', method: 'GET' })).status, 404);
  assert.equal((await handler({ url: 'app://synclife/index.html', method: 'POST' })).status, 405);
  const before = reads.length;
  const denied = await handler({ url: 'app://synclife/..%2f..%2fetc%2fpasswd', method: 'GET' });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('content-security-policy'), "default-src 'none'");
  assert.equal(reads.length, before, 'no filesystem access for rejected paths');

  const failing = createAppProtocolHandler({
    rootDir: ROOT,
    csp: 'x',
    readFile: async () => {
      throw Object.assign(new Error('EACCES: /secret/path'), { code: 'EACCES' });
    },
  });
  const err = await failing({ url: 'app://synclife/index.html', method: 'GET' });
  assert.equal(err.status, 500);
  assert.ok(!(await err.text()).includes('/secret/path'));
});

test('OCR folder: served only in OCR builds, only files directly in ocr/, with application/wasm for the core', () => {
  const on = { ocrAssets: true };
  assert.deepEqual(resolveAppAsset(ROOT, 'app://synclife/ocr/tesseract-core-simd-lstm.wasm', on), {
    ok: true,
    filePath: path.join(ROOT, 'ocr', 'tesseract-core-simd-lstm.wasm'),
    contentType: 'application/wasm',
  });
  const lang = resolveAppAsset(ROOT, 'app://synclife/ocr/eng.traineddata', on);
  assert.ok(lang.ok && lang.contentType === 'application/octet-stream');
  const worker = resolveAppAsset(ROOT, 'app://synclife/ocr/rota-ocr-worker.js', on);
  assert.ok(worker.ok && worker.contentType === 'text/javascript; charset=utf-8');
  const notice = resolveAppAsset(ROOT, 'app://synclife/ocr/THIRD-PARTY-NOTICES.txt', on);
  assert.ok(notice.ok && notice.contentType.startsWith('text/plain'));
  const cases: [string, number][] = [
    ['app://synclife/tesseract-core-simd-lstm.wasm', 404], // .wasm only inside ocr/
    ['app://synclife/assets/x.traineddata', 404],
    ['app://synclife/ocr/sub/x.wasm', 404], // no subfolders
    ['app://synclife/ocr/', 404],
    ['app://synclife/ocr/x.exe', 404],
    ['app://synclife/ocr/..%2f..%2fpackage.json', 403],
    ['app://synclife/ocr/%2e%2e%2fmain.cjs', 403],
    ['app://synclife/ocr/.hidden.wasm', 403],
    ['app://synclife/ocr/x%00.wasm', 400],
    ['app://synclife/ocr\\..\\x.wasm', 400],
    ['app://other/ocr/eng.traineddata', 403],
  ];
  for (const [url, status] of cases) assert.deepEqual(resolveAppAsset(ROOT, url, on), { ok: false, status }, url);
  // Strict build: nothing under ocr/ (in any letter case), whatever the extension.
  for (const url of ['app://synclife/ocr/rota-ocr-worker.js', 'app://synclife/ocr/tesseract-core-simd-lstm.wasm', 'app://synclife/OCR/rota-ocr-worker.js']) {
    assert.deepEqual(resolveAppAsset(ROOT, url), { ok: false, status: 404 }, url);
  }
  const upper = resolveAppAsset(ROOT, 'app://synclife/OCR/x.wasm', on);
  assert.ok(upper.ok && upper.contentType === 'application/wasm', 'case-insensitive file systems: same rules for OCR/');
});

test('handler serves OCR files with the page CSP (the worker inherits nothing), nosniff and the wasm type; strict builds refuse them', async () => {
  const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
  const readFile = async (p: string) => {
    if (p === path.join(ROOT, 'ocr', 'tesseract-core-simd-lstm.wasm')) return wasm;
    throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  };
  const csp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'";
  const on = createAppProtocolHandler({ rootDir: ROOT, csp, ocrAssets: true, readFile });
  const r = await on({ url: 'app://synclife/ocr/tesseract-core-simd-lstm.wasm', method: 'GET' });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/wasm');
  assert.equal(r.headers.get('content-security-policy'), csp);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), wasm);
  const off = createAppProtocolHandler({ rootDir: ROOT, csp: "default-src 'none'", readFile });
  assert.equal((await off({ url: 'app://synclife/ocr/tesseract-core-simd-lstm.wasm', method: 'GET' })).status, 404);
});
