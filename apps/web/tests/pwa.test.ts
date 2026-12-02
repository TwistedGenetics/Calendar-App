// Unit tests for the PWA shell: routing rules, CSP, index.html transform,
// manifest, theme colours and icons. Browser behaviour is verified separately
// in headless Chromium by scripts/verify-pwa.ts. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { buildWebCsp } from '../src/csp';
import { ANCHORS, findInlineCode, PWA_SCRIPT_TAG, transformIndexHtml } from '../src/html';
import { composeIconSvg, glyphInnerMarkup, ICON_SPECS, pngSize, SVG_ICON_FILE } from '../src/icons';
import { createWebManifest, MANIFEST_ICONS } from '../src/manifest';
import {
  cacheNameFor,
  createShellRouter,
  integrityMatches,
  ocrCacheNameFor,
  staleCaches,
  validateOcrAssets,
  validatePrecache,
  type PrecacheEntry,
} from '../src/sw-logic';
import { themeColorFor, validateThemeColors } from '../src/theme-color';
import { loadUiThemeColors, renderApprovedAppIcon, sha256Hex, UI_ROOT, WEB_ROOT } from '../src/ui-sources';

const SCOPE = 'https://synclife.example.test/app/';
const I = `sha256-${'A'.repeat(43)}=`;
const PRECACHE: PrecacheEntry[] = [
  { url: './', integrity: I },
  { url: './app.js', integrity: I },
  { url: './app.css', integrity: I },
  { url: './icons/icon-192.png', integrity: I },
  { url: './manifest.webmanifest', integrity: I },
];
const COLORS = { light: '#F3F5F9', dark: '#101622' };
const get = (url: string, mode = 'no-cors', headers: Record<string, string> = {}) => ({
  method: 'GET',
  url,
  mode,
  headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
});

test('router serves the cached shell page for navigations to the scope root or index.html (any query)', () => {
  const r = createShellRouter(SCOPE, PRECACHE);
  for (const url of [SCOPE, `${SCOPE}?frame=mac`, `${SCOPE}index.html`, `${SCOPE}#/calendar/month`]) {
    assert.deepEqual(r.decide(get(url, 'navigate')), { kind: 'shell', key: SCOPE }, url);
  }
  for (const url of [`${SCOPE}api/session`, `${SCOPE}other.html`, 'https://synclife.example.test/', 'https://evil.example.test/app/']) {
    assert.deepEqual(r.decide(get(url, 'navigate')), { kind: 'network' }, url);
  }
});

test('router serves only exact precached assets; API, images, queries, ranges and other origins go to the network', () => {
  const r = createShellRouter(SCOPE, PRECACHE);
  assert.deepEqual(r.decide(get(`${SCOPE}app.js`)), { kind: 'shell', key: `${SCOPE}app.js` });
  assert.deepEqual(r.decide(get(`${SCOPE}icons/icon-192.png`)), { kind: 'shell', key: `${SCOPE}icons/icon-192.png` });
  const network = [
    get(`${SCOPE}api/events`),
    get(`${SCOPE}rota/photo-0001.jpg`),
    get(`${SCOPE}app.js?v=2`),
    get(`${SCOPE}app.js`, 'no-cors', { range: 'bytes=0-10' }),
    get(SCOPE), // the page itself only via navigation
    get('https://cdn.example.test/app/app.js'),
    { ...get(`${SCOPE}app.js`), method: 'POST' },
    { ...get(`${SCOPE}app.js`), method: 'HEAD' },
    get('blob:https://synclife.example.test/1234'),
    get('data:image/png;base64,AAAA'),
    get('not a url'),
  ];
  for (const req of network) assert.deepEqual(r.decide(req), { kind: 'network' }, `${req.method} ${req.url}`);
});

test('precache list is validated: relative, no traversal or query, unique, SRI, shell page present', () => {
  assert.equal(validatePrecache(PRECACHE).length, PRECACHE.length);
  for (const bad of [
    [{ url: './app.js', integrity: I }],
    [...PRECACHE, { url: '../secret', integrity: I }],
    [...PRECACHE, { url: './a/../b.js', integrity: I }],
    [...PRECACHE, { url: 'https://cdn.example.test/x.js', integrity: I }],
    [...PRECACHE, { url: './x.js?v=1', integrity: I }],
    [...PRECACHE, { url: './app.js', integrity: I }],
    [...PRECACHE, { url: './x.js', integrity: 'sha1-abc' }],
  ]) {
    assert.throws(() => validatePrecache(bad), Error, JSON.stringify(bad.at(-1)));
  }
});

test('cache names are versioned; only older SYNC LIFE shell caches are deleted on activation', () => {
  assert.equal(cacheNameFor('0123456789abcdef'), 'synclife-shell-0123456789abcdef');
  assert.throws(() => cacheNameFor('../x'));
  assert.deepEqual(staleCaches(['synclife-shell-aaaaaaaaaaaaaaaa', 'synclife-shell-bbbbbbbbbbbbbbbb', 'other-app', 'synclife-data'], 'synclife-shell-bbbbbbbbbbbbbbbb'), ['synclife-shell-aaaaaaaaaaaaaaaa']);
});

const OCR: PrecacheEntry[] = [
  { url: './ocr/rota-ocr-worker.js', integrity: I },
  { url: './ocr/tesseract-core-simd-lstm.js', integrity: I },
  { url: './ocr/tesseract-core-simd-lstm.wasm', integrity: I },
  { url: './ocr/eng.traineddata', integrity: I },
];

test('OCR files: routed to the verified OCR cache (exact paths only), never precached; other OCR-looking requests go to the network', () => {
  const r = createShellRouter(SCOPE, PRECACHE, OCR);
  assert.deepEqual(r.decide(get(`${SCOPE}ocr/tesseract-core-simd-lstm.wasm`, 'cors')), { kind: 'ocr', key: `${SCOPE}ocr/tesseract-core-simd-lstm.wasm`, integrity: I });
  assert.deepEqual(r.decide(get(`${SCOPE}ocr/rota-ocr-worker.js`, 'same-origin')), { kind: 'ocr', key: `${SCOPE}ocr/rota-ocr-worker.js`, integrity: I });
  for (const req of [
    get(`${SCOPE}ocr/eng.traineddata?v=2`),
    get(`${SCOPE}ocr/eng.traineddata`, 'cors', { range: 'bytes=0-9' }),
    get(`${SCOPE}ocr/other.wasm`),
    get(`${SCOPE}ocr/LICENSE-tesseract.js-core.txt`),
    get(`https://cdn.example.test/app/ocr/eng.traineddata`),
    { ...get(`${SCOPE}ocr/eng.traineddata`), method: 'POST' },
    get(`${SCOPE}ocr/eng.traineddata`, 'navigate'),
  ]) {
    assert.deepEqual(r.decide(req), { kind: 'network' }, `${req.method} ${req.url} ${req.mode}`);
  }
  assert.deepEqual(r.ocrKeys.length, 4);
  assert.ok(!r.keys.some((k) => k.includes('/ocr/')), 'OCR files are not precached');
  assert.throws(() => createShellRouter(SCOPE, [...PRECACHE, { url: './ocr/eng.traineddata', integrity: I }], OCR), /must not be precached/);
  // Builds without OCR: the same paths are ordinary network requests.
  assert.deepEqual(createShellRouter(SCOPE, PRECACHE).decide(get(`${SCOPE}ocr/eng.traineddata`)), { kind: 'network' });
});

test('OCR file list is validated: ./ocr/<file> only, SRI, unique', () => {
  assert.equal(validateOcrAssets(OCR).length, 4);
  for (const bad of [
    { url: './app.js', integrity: I },
    { url: './ocr/../app.js', integrity: I },
    { url: './ocr/sub/x.js', integrity: I },
    { url: 'https://cdn.example.test/ocr/x.wasm', integrity: I },
    { url: './ocr/x.wasm?v=1', integrity: I },
    { url: './ocr/x.wasm', integrity: 'sha384-abc' },
    OCR[0]!,
  ]) {
    assert.throws(() => validateOcrAssets([...OCR, bad]), Error, JSON.stringify(bad));
  }
});

test('OCR cache: versioned name; stale OCR caches are deleted, and all of them in a build without OCR', () => {
  const ocr = ocrCacheNameFor('fedcba9876543210');
  assert.equal(ocr, 'synclife-ocr-fedcba9876543210');
  assert.throws(() => ocrCacheNameFor('x'));
  const names = ['synclife-shell-aaaaaaaaaaaaaaaa', 'synclife-shell-bbbbbbbbbbbbbbbb', 'synclife-ocr-0000000000000000', ocr, 'other-app'];
  assert.deepEqual(staleCaches(names, 'synclife-shell-bbbbbbbbbbbbbbbb', ocr), ['synclife-shell-aaaaaaaaaaaaaaaa', 'synclife-ocr-0000000000000000']);
  assert.deepEqual(staleCaches(names, 'synclife-shell-bbbbbbbbbbbbbbbb', null), ['synclife-shell-aaaaaaaaaaaaaaaa', 'synclife-ocr-0000000000000000', ocr]);
});

test('integrityMatches: a cached OCR file is served only when its SHA-256 matches the build', async () => {
  const bytes = new TextEncoder().encode('synthetic wasm bytes');
  const sri = `sha256-${createHash('sha256').update(bytes).digest('base64')}`;
  assert.equal(await integrityMatches(bytes.buffer, sri, crypto.subtle), true);
  const tampered = bytes.slice();
  tampered[0] = tampered[0]! ^ 1;
  assert.equal(await integrityMatches(tampered.buffer, sri, crypto.subtle), false);
  assert.equal(await integrityMatches(bytes.buffer, 'sha256-short', crypto.subtle), false);
  assert.equal(await integrityMatches(bytes.buffer, `sha512-${'A'.repeat(86)}==`, crypto.subtle), false);
});

test('CSP: hash-free, no eval; wasm only in OCR builds; frame-ancestors only in the header form', () => {
  const meta = buildWebCsp();
  assert.match(meta, /^default-src 'none'; script-src 'self'; style-src 'self';/);
  assert.match(meta, /worker-src 'self'; manifest-src 'self';/);
  assert.doesNotMatch(meta, /unsafe|sha256-|nonce-|frame-ancestors|\*|http:/);
  for (const delivery of ['meta', 'header'] as const) {
    const ocr = buildWebCsp({ ocr: true }, delivery);
    assert.match(ocr, /script-src 'self' 'wasm-unsafe-eval';/);
    assert.doesNotMatch(ocr, /'unsafe-eval'|'unsafe-inline'/);
    assert.match(ocr, /worker-src 'self';/);
    assert.match(ocr, /child-src 'none';/);
    assert.equal(ocr.replace(" 'wasm-unsafe-eval'", ''), buildWebCsp({}, delivery), 'OCR adds exactly one source');
  }
  assert.match(buildWebCsp({}, 'header'), /frame-ancestors 'none'$/);
  assert.match(buildWebCsp({ connectSrc: ['https://sync.example.test'] }), /connect-src 'self' https:\/\/sync\.example\.test;/);
  for (const bad of ['http://sync.example.test', 'https://*.example.test', "https://x.test; script-src 'unsafe-inline'", 'https://x.test/path']) {
    assert.throws(() => buildWebCsp({ connectSrc: [bad] }), Error, bad);
  }
});

const UI_PAGE = `<!doctype html><html><head>\n    ${ANCHORS.charset}\n    <title>SYNC LIFE</title>\n    ${ANCHORS.stylesheet}\n  </head><body><div id="root"></div>\n    ${ANCHORS.appScript}\n  </body></html>`;

test('index.html transform: CSP first, PWA head tags, pwa.js before app.js; refuses unexpected pages', () => {
  const out = transformIndexHtml(UI_PAGE, { csp: buildWebCsp(), colors: COLORS, appName: 'SYNC LIFE' });
  assert.ok(out.indexOf('http-equiv="Content-Security-Policy"') < out.indexOf('<title>'), 'CSP before other content');
  assert.ok(out.indexOf(PWA_SCRIPT_TAG) < out.indexOf(ANCHORS.appScript), 'hook before the app');
  for (const tag of ['rel="manifest"', 'media="(prefers-color-scheme: light)" content="#F3F5F9"', 'media="(prefers-color-scheme: dark)" content="#101622"', 'apple-mobile-web-app-capable', 'black-translucent', 'rel="apple-touch-icon"']) {
    assert.ok(out.includes(tag), tag);
  }
  assert.deepEqual(findInlineCode(out), []);
  assert.throws(() => transformIndexHtml(out, { csp: buildWebCsp(), colors: COLORS, appName: 'x' }), /already has PWA tags/);
  assert.throws(() => transformIndexHtml(UI_PAGE.replace(ANCHORS.appScript, ''), { csp: '', colors: COLORS, appName: 'x' }), /appScript anchor/);
  for (const inline of ['<style>a{}</style>', '<div style="color:red"></div>', '<img src=x onerror="alert(1)">', '<script>alert(1)</script>']) {
    assert.throws(() => transformIndexHtml(UI_PAGE.replace('<div id="root"></div>', inline), { csp: '', colors: COLORS, appName: 'x' }), /CSP allows none/, inline);
  }
});

test('index.html transform: the OCR meta tag follows the CSP only when the build ships OCR', () => {
  const meta = 'version=1; path=./ocr/; builds=simd';
  const out = transformIndexHtml(UI_PAGE, { csp: buildWebCsp({ ocr: true }), colors: COLORS, appName: 'SYNC LIFE', ocrMeta: meta });
  const csp = out.indexOf('http-equiv="Content-Security-Policy"');
  const ocr = out.indexOf(`<meta name="synclife-ocr" content="${meta}" />`);
  assert.ok(csp > 0 && ocr > csp && ocr < out.indexOf('<title>'), 'CSP, then the OCR tag, before anything else');
  assert.ok(!transformIndexHtml(UI_PAGE, { csp: buildWebCsp(), colors: COLORS, appName: 'x' }).includes('synclife-ocr'));
  assert.throws(() => transformIndexHtml(UI_PAGE.replace('<title>', '<meta name="synclife-ocr" content="x" /><title>'), { csp: '', colors: COLORS, appName: 'x' }), /already has PWA tags/);
});

test('the real UI index.html transforms cleanly', async () => {
  const html = await readFile(path.join(UI_ROOT, 'index.html'), 'utf8');
  const out = transformIndexHtml(html, { csp: buildWebCsp(), colors: COLORS, appName: 'SYNC LIFE' });
  assert.ok(out.includes('./pwa.js') && out.includes('./manifest.webmanifest'));
});

test('manifest: relative id/start_url/scope, standalone, Night colours, any + maskable icons', () => {
  const m = createWebManifest(COLORS);
  assert.equal(m.id, './');
  assert.equal(m.start_url, './');
  assert.equal(m.scope, './');
  assert.equal(m.display, 'standalone');
  assert.equal(m.background_color, '#101622');
  assert.equal(m.theme_color, '#101622');
  assert.equal(m.short_name.length <= 12, true, 'short name fits under a home-screen icon');
  const purposes = m.icons.map((i) => `${i.sizes}/${i.purpose}`);
  for (const need of ['192x192/any', '512x512/any', '192x192/maskable', '512x512/maskable']) assert.ok(purposes.includes(need), need);
  for (const icon of m.icons) assert.ok(!icon.src.startsWith('/') && !icon.src.includes('..'), icon.src);
});

test('theme colours: validated #RRGGBB; data-theme picks Day or Night, anything else is ignored', () => {
  assert.deepEqual(validateThemeColors({ light: '#f3f5f9', dark: '#101622' }), COLORS);
  assert.throws(() => validateThemeColors({ light: 'red', dark: '#101622' }));
  assert.equal(themeColorFor('light', COLORS), '#F3F5F9');
  assert.equal(themeColorFor('dark', COLORS), '#101622');
  assert.equal(themeColorFor('system', COLORS), null);
  assert.equal(themeColorFor(undefined, COLORS), null);
});

test('theme colours come from the approved UI tokens', async () => {
  assert.deepEqual(await loadUiThemeColors(), COLORS);
});

test('icons: composed from the approved <AppIcon>; committed PNGs are current, sized and checksummed', async () => {
  const glyph = await renderApprovedAppIcon();
  const record = JSON.parse(await readFile(path.join(WEB_ROOT, 'icons/ICONS.json'), 'utf8')) as { sourceSha256: string; background: string; files: Record<string, { size: number; sha256: string }> };
  assert.equal(sha256Hex(glyph), record.sourceSha256, 'the UI app icon changed: run apps/web/scripts/generate-icons.ts');
  assert.equal(record.background, COLORS.dark);
  for (const spec of ICON_SPECS) {
    const bytes = new Uint8Array(await readFile(path.join(WEB_ROOT, 'icons', spec.file)));
    assert.deepEqual(pngSize(bytes), { width: spec.size, height: spec.size }, spec.file);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), record.files[spec.file]?.sha256, spec.file);
  }
  const svg = await readFile(path.join(WEB_ROOT, 'icons', SVG_ICON_FILE), 'utf8');
  assert.equal(sha256Hex(svg), record.files[SVG_ICON_FILE]?.sha256);
  for (const icon of MANIFEST_ICONS) assert.ok(icon.src === `icons/${SVG_ICON_FILE}` || ICON_SPECS.some((s) => `icons/${s.file}` === icon.src), icon.src);
});

test('icon composition: opaque variants fill the canvas; glyph markup is checked', async () => {
  const glyph = await renderApprovedAppIcon();
  const maskable = composeIconSvg(glyph, 512, 0.62, '#101622');
  assert.match(maskable, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="512" height="512"/);
  assert.match(maskable, /<rect width="512" height="512" fill="#101622"\/>/);
  assert.match(maskable, /<svg x="97\.28" y="97\.28" width="317\.44" height="317\.44" viewBox="0 0 48 48">/);
  assert.doesNotMatch(composeIconSvg(glyph, 192, 0.88, null), /<rect width="192"/);
  assert.throws(() => glyphInnerMarkup('<svg viewBox="0 0 24 24"></svg>'));
  assert.throws(() => glyphInnerMarkup('<svg viewBox="0 0 48 48"><script>alert(1)</script></svg>'));
  assert.throws(() => composeIconSvg(glyph, 512, 1.5, null));
  assert.throws(() => pngSize(new Uint8Array([1, 2, 3])));
});
