import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildContentSecurityPolicy, connectOriginsFromBuild, securityHeaders, validateHttpsOrigin } from '../src/security/csp';
import { APP_ENTRY_URL, APP_SCHEME_PRIVILEGES, isAppUrl } from '../src/security/origin';
import {
  ALLOWED_RENDERER_PERMISSIONS,
  decideNavigation,
  decideWindowOpen,
  DEFAULT_EXTERNAL_LINK_HOSTS,
  isAllowedExternalUrl,
  isAllowedRequest,
  isPermissionAllowed,
  isTrustedIpcSender,
} from '../src/security/policies';
import { createMainWindowOptions, parseSecureProtectionArg, SECURE_PROTECTION_ARG, TITLE_BAR_HEIGHT_PX, TRAFFIC_LIGHT_POSITION } from '../src/security/window-options';

test('window options are hardened', () => {
  const o = createMainWindowOptions({ preloadPath: '/app/dist/preload.cjs', isPackaged: true, darkMode: true, secureProtection: 'os' });
  const w = o.webPreferences;
  assert.equal(w.contextIsolation, true);
  assert.equal(w.nodeIntegration, false);
  assert.equal(w.nodeIntegrationInWorker, false);
  assert.equal(w.nodeIntegrationInSubFrames, false);
  assert.equal(w.sandbox, true);
  assert.equal(w.webSecurity, true);
  assert.equal(w.allowRunningInsecureContent, false);
  assert.equal(w.webviewTag, false);
  assert.equal(w.experimentalFeatures, false);
  assert.equal(w.navigateOnDragDrop, false);
  assert.equal(w.devTools, false, 'no devtools in packaged builds');
  assert.equal(w.preload, '/app/dist/preload.cjs');
  // The remote module was removed in Electron 14; no option may re-enable it.
  assert.ok(!('enableRemoteModule' in w));
  assert.ok(!JSON.stringify(o).includes('remote'));
  assert.equal(createMainWindowOptions({ preloadPath: 'p', isPackaged: false, darkMode: false, secureProtection: 'os' }).webPreferences.devTools, true);
});

test('secure-storage protection reaches the sandboxed preload as one argv flag; anything else reads as memory', () => {
  const os = createMainWindowOptions({ preloadPath: 'p', isPackaged: true, darkMode: false, secureProtection: 'os' }).webPreferences.additionalArguments;
  const mem = createMainWindowOptions({ preloadPath: 'p', isPackaged: true, darkMode: false, secureProtection: 'memory' }).webPreferences.additionalArguments;
  assert.deepEqual(os, [`${SECURE_PROTECTION_ARG}os`]);
  assert.deepEqual(mem, [`${SECURE_PROTECTION_ARG}memory`]);
  assert.equal(parseSecureProtectionArg(['/electron', '--type=renderer', ...os]), 'os');
  assert.equal(parseSecureProtectionArg(['/electron', ...mem]), 'memory');
  for (const argv of [[], [`${SECURE_PROTECTION_ARG}hardware`], [`${SECURE_PROTECTION_ARG}os`, `${SECURE_PROTECTION_ARG}os`], [`${SECURE_PROTECTION_ARG}OS`], [42]]) {
    assert.equal(parseSecureProtectionArg(argv), 'memory', JSON.stringify(argv));
  }
});

test('window chrome matches the UI title bar', () => {
  const o = createMainWindowOptions({ preloadPath: 'p', isPackaged: true, darkMode: false, secureProtection: 'os' });
  assert.equal(o.titleBarStyle, 'hiddenInset');
  assert.deepEqual(o.trafficLightPosition, TRAFFIC_LIGHT_POSITION);
  assert.equal(TITLE_BAR_HEIGHT_PX, 38);
  assert.equal(o.trafficLightPosition.y * 2 + 14, TITLE_BAR_HEIGHT_PX, 'buttons centred vertically');
  assert.ok(o.minWidth >= 760, 'stays in the desktop layout');
  assert.equal(o.show, false);
  assert.equal(o.backgroundColor, '#F3F5F9');
});

test('CSP forbids inline code, eval, frames and foreign connections', () => {
  const csp = buildContentSecurityPolicy();
  const d = Object.fromEntries(csp.split('; ').map((part) => [part.split(' ')[0], part.split(' ').slice(1)]));
  assert.deepEqual(d['default-src'], ["'none'"]);
  assert.deepEqual(d['script-src'], ["'self'"]);
  assert.deepEqual(d['style-src'], ["'self'"]);
  assert.deepEqual(d['connect-src'], ["'self'"]);
  assert.deepEqual(d['object-src'], ["'none'"]);
  assert.deepEqual(d['frame-src'], ["'none'"]);
  assert.deepEqual(d['frame-ancestors'], ["'none'"]);
  assert.deepEqual(d['base-uri'], ["'none'"]);
  assert.deepEqual(d['form-action'], ["'none'"]);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|wasm-unsafe-eval|\*|http:/);
});

test('CSP with on-device OCR (ADR-014): adds only wasm-unsafe-eval; workers stay self; never unsafe-eval', () => {
  const strict = buildContentSecurityPolicy();
  const ocr = buildContentSecurityPolicy({ ocr: true });
  const d = Object.fromEntries(ocr.split('; ').map((part) => [part.split(' ')[0], part.split(' ').slice(1)]));
  assert.deepEqual(d['script-src'], ["'self'", "'wasm-unsafe-eval'"]);
  assert.deepEqual(d['worker-src'], ["'self'"]);
  assert.deepEqual(d['child-src'], ["'none'"]);
  assert.deepEqual(d['default-src'], ["'none'"]);
  assert.doesNotMatch(ocr, /'unsafe-eval'|'unsafe-inline'|\*|http:/);
  assert.equal(ocr.replace(" 'wasm-unsafe-eval'", ''), strict, 'exactly one source added');
  assert.equal(buildContentSecurityPolicy({ ocr: false }), strict);
});

test('CSP connect-src accepts only bare https origins', () => {
  assert.match(buildContentSecurityPolicy({ connectSrc: ['https://api.example.test'] }), /connect-src 'self' https:\/\/api\.example\.test;/);
  for (const bad of ['http://api.example.test', 'https://*.example.test', 'https://user:pw@example.test', 'https://example.test/path', 'wss://example.test', "https://example.test; script-src 'unsafe-inline'"]) {
    assert.throws(() => validateHttpsOrigin(bad), Error, bad);
  }
});

test('build-time household server (--connect-src): bare https origins only, checked again at start-up', () => {
  assert.deepEqual(connectOriginsFromBuild(undefined), []);
  assert.deepEqual(connectOriginsFromBuild([]), []);
  assert.deepEqual(connectOriginsFromBuild(['https://sync.example.test', 'https://sync.example.test/']), ['https://sync.example.test']);
  assert.deepEqual(connectOriginsFromBuild(['https://sync.example.test:8443']), ['https://sync.example.test:8443']);
  for (const bad of ['https://sync.example.test', ['http://sync.example.test'], ['https://sync.example.test/api'], [42], ['https://a.test', 'https://b.test', 'https://c.test', 'https://d.test', 'https://e.test'], null]) {
    assert.throws(() => connectOriginsFromBuild(bad), Error, JSON.stringify(bad));
  }
  // The origin reaches both layers: the CSP and the main process's request filter.
  const origins = connectOriginsFromBuild(['https://sync.example.test']);
  assert.match(buildContentSecurityPolicy({ connectSrc: origins }), /connect-src 'self' https:\/\/sync\.example\.test;/);
  assert.equal(isAllowedRequest('https://sync.example.test/v1/events', { connectOrigins: origins, allowDevtools: false }), true);
  assert.equal(isAllowedRequest('https://elsewhere.example.test/', { connectOrigins: origins, allowDevtools: false }), false);
});

test('CSP style-src is hash-free: the UI ships its tokens as static CSS (platform-002)', () => {
  const csp = buildContentSecurityPolicy({ connectSrc: ['https://api.example.test'] });
  assert.match(csp, /style-src 'self';/);
  assert.match(csp, /script-src 'self';/);
  assert.doesNotMatch(csp, /sha256-|nonce-|unsafe/);
});

test('security headers include CSP, nosniff and no-store', () => {
  const h = securityHeaders('default-src none');
  assert.equal(h['content-security-policy'], 'default-src none');
  assert.equal(h['x-content-type-options'], 'nosniff');
  assert.equal(h['cache-control'], 'no-store');
  assert.equal(h['x-frame-options'], 'DENY');
  assert.equal(h['permissions-policy'], 'camera=(), microphone=(), geolocation=(), usb=(), serial=(), hid=(), payment=()', 'web PWA policy list; no unrecognised features');
});

test('app origin is privileged as standard and secure only', () => {
  assert.deepEqual({ ...APP_SCHEME_PRIVILEGES }, { standard: true, secure: true, supportFetchAPI: true, corsEnabled: false, stream: false });
  assert.equal(isAppUrl(APP_ENTRY_URL), true);
  for (const bad of ['app://evil/index.html', 'app://synclife:8080/', 'app://user@synclife/', 'file:///etc/passwd', 'https://synclife/', 42, undefined]) {
    assert.equal(isAppUrl(bad), false, String(bad));
  }
});

test('navigation stays in the app; only allow-listed https opens in the browser', () => {
  const hosts = ['help.example.test'];
  assert.deepEqual(DEFAULT_EXTERNAL_LINK_HOSTS, []);
  assert.equal(decideNavigation('app://synclife/index.html', hosts), 'allow');
  assert.equal(decideNavigation('https://help.example.test/page', hosts), 'open-external');
  for (const url of [
    'https://evil.example.test/',
    'http://help.example.test/',
    'https://help.example.test:8443/',
    'https://user@help.example.test/',
    'https://help.example.test.evil.test/',
    'file:///Users/someone/',
    'javascript:alert(1)',
    'mailto:someone@example.test',
    'not a url',
  ]) {
    assert.equal(decideNavigation(url, hosts), 'deny', url);
  }
  assert.equal(isAllowedExternalUrl('https://help.example.test/', []), false);
});

test('window.open never creates an Electron window', () => {
  assert.equal(decideWindowOpen('app://synclife/index.html', []), 'deny');
  assert.equal(decideWindowOpen('https://help.example.test/', ['help.example.test']), 'open-external');
  assert.equal(decideWindowOpen('https://other.example.test/', ['help.example.test']), 'deny');
});

test('permission handler denies everything except sanitised clipboard write from the app', () => {
  assert.deepEqual([...ALLOWED_RENDERER_PERMISSIONS], ['clipboard-sanitized-write']);
  assert.equal(isPermissionAllowed('clipboard-sanitized-write', 'app://synclife/index.html'), true);
  assert.equal(isPermissionAllowed('clipboard-sanitized-write', 'app://synclife'), true);
  assert.equal(isPermissionAllowed('clipboard-sanitized-write', 'https://evil.example.test'), false);
  for (const p of ['media', 'geolocation', 'notifications', 'midi', 'midiSysex', 'pointerLock', 'fullscreen', 'openExternal', 'clipboard-read', 'hid', 'serial', 'usb', 'unknown']) {
    assert.equal(isPermissionAllowed(p, 'app://synclife/index.html'), false, p);
  }
  assert.equal(isPermissionAllowed('clipboard-sanitized-write', undefined), false);
});

test('request filter allows only the app, inline data and approved origins', () => {
  const opts = { connectOrigins: ['https://api.example.test'], allowDevtools: false };
  assert.equal(isAllowedRequest('app://synclife/app.js', opts), true);
  assert.equal(isAllowedRequest('data:image/png;base64,AAAA', opts), true);
  assert.equal(isAllowedRequest('blob:app://synclife/1234', opts), true);
  assert.equal(isAllowedRequest('https://api.example.test/rest/v1', opts), true);
  for (const url of ['https://evil.example.test/', 'http://api.example.test/', 'wss://api.example.test/', 'file:///etc/hosts', 'devtools://devtools/bundled/x', 'app://other/x', 'https://u:p@api.example.test/']) {
    assert.equal(isAllowedRequest(url, opts), false, url);
  }
  assert.equal(isAllowedRequest('devtools://devtools/bundled/x', { ...opts, allowDevtools: true }), true);
});

test('IPC is trusted only from the top frame of our window on the app origin', () => {
  const trusted = new Set([7]);
  const good = { webContentsId: 7, frameUrl: 'app://synclife/index.html', isTopFrame: true };
  assert.equal(isTrustedIpcSender(good, trusted), true);
  assert.equal(isTrustedIpcSender({ ...good, webContentsId: 8 }, trusted), false);
  assert.equal(isTrustedIpcSender({ ...good, isTopFrame: false }, trusted), false);
  assert.equal(isTrustedIpcSender({ ...good, frameUrl: 'https://evil.example.test/' }, trusted), false);
  assert.equal(isTrustedIpcSender({ ...good, frameUrl: undefined }, trusted), false);
});
