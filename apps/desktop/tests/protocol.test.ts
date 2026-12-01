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
