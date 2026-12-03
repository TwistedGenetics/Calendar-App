// Verifies the BUILT desktop bundles without Electron installed.
//   node apps/desktop/scripts/verify-bundle.mjs            bundle wiring checks
//   node apps/desktop/scripts/verify-bundle.mjs --browser  also load the UI in headless
//                                                           Chromium under the real CSP headers
//   ... --browser --screenshot <file.png>                   and save a 1440x900 screenshot
//                                                           (Electron user agent, so the UI shows
//                                                           its Electron title bar mode)
// It loads dist/main.cjs and dist/preload.cjs with a recording fake of the
// 'electron' module, then drives renderer -> preload bridge -> IPC -> main
// services end to end (secure storage writes to a temporary userData folder).
// Both build variants are checked: dist/ as built (default: with on-device OCR),
// and the other variant (strict --no-ocr, or OCR) built into a temporary folder.
// With --browser, every response comes from the BUILT main.cjs's own app://
// protocol handler (bridged to http://127.0.0.1 because Chrome cannot load a custom
// scheme), so the renderer gets exactly the CSP and headers Electron would send; in
// the OCR variant a synthetic rota photo is read through the UI by the real
// WebAssembly worker (ADR-014 checks shared with verify-pwa).
// This checks our wiring, not Electron itself: real-Electron behaviour (the app://
// scheme, sandboxed renderer, Workers on a custom scheme) remains unverified until
// Electron is installed and the app is run on macOS.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import Module, { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';
import { buildDesktop } from './build.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const withBrowser = process.argv.includes('--browser');
const shotIndex = process.argv.indexOf('--screenshot');
const screenshotPath = shotIndex > 0 ? path.resolve(process.argv[shotIndex + 1]) : undefined;
const TOKEN = 'synthetic-session-token-not-real';
const results = [];
const check = (name, fn) => {
  fn();
  results.push(name);
};
/** Async variant: failures throw (the run stops), like check(). */
const checkAsync = async (name, fn) => {
  const detail = await fn();
  results.push(detail ? `${name} (${detail})` : name);
};
const ocrChecks = () => tsImport('../../../packages/platform/tooling/shell-ocr-checks.ts', import.meta.url);
/** Synthetic household server origin for the --connect-src variant (never contacted). */
const TEST_SERVER = 'https://sync.example.test';

function createFakeElectron(userData) {
  const rec = { schemes: [], handlers: new Map(), windows: [], appEvents: new Map(), session: {}, exposed: new Map(), sandbox: false };
  let nextId = 1;
  class BrowserWindow {
    constructor(options) {
      this.options = options;
      this.events = new Map();
      this.webContents = {
        id: nextId++,
        events: new Map(),
        on: (event, l) => this.webContents.events.set(event, l),
        setWindowOpenHandler: (h) => (this.webContents.openHandler = h),
      };
      rec.windows.push(this);
      rec.appEvents.get('web-contents-created')?.({}, this.webContents);
    }
    static getAllWindows() {
      return rec.windows;
    }
    loadURL(url) {
      this.loadedUrl = url;
      return Promise.resolve();
    }
    once(event, l) {
      this.events.set(event, l);
    }
    on(event, l) {
      this.events.set(event, l);
    }
    show() {}
    focus() {}
    isMinimized() {
      return false;
    }
    restore() {}
  }
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(Buffer.from(s).map((b) => b ^ 0x5a)),
    decryptString: (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString(),
  };
  const electron = {
    app: {
      isPackaged: true,
      getPath: () => userData,
      whenReady: () => Promise.resolve(),
      on: (event, l) => rec.appEvents.set(event, l),
      quit: () => (rec.quit = true),
      requestSingleInstanceLock: () => true,
      enableSandbox: () => (rec.sandbox = true),
    },
    BrowserWindow,
    protocol: {
      registerSchemesAsPrivileged: (s) => rec.schemes.push(...s),
      handle: (scheme, h) => (rec.protocolHandler = { scheme, h }),
    },
    session: {
      defaultSession: {
        setPermissionRequestHandler: (h) => (rec.session.request = h),
        setPermissionCheckHandler: (h) => (rec.session.check = h),
        setDevicePermissionHandler: (h) => (rec.session.device = h),
        webRequest: { onBeforeRequest: (filter, l) => (rec.session.beforeRequest = { filter, l }) },
      },
    },
    ipcMain: { handle: (channel, l) => rec.handlers.set(channel, l) },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    safeStorage,
    shell: { openExternal: async (url) => (rec.opened = url) },
    Notification: class {
      static isSupported() {
        return true;
      }
      constructor(o) {
        this.o = o;
      }
      on() {}
      show() {}
    },
    nativeTheme: { shouldUseDarkColors: true },
    contextBridge: { exposeInMainWorld: (key, api) => rec.exposed.set(key, api) },
  };
  return { electron, rec };
}

function loadWithFakeElectron(file, electron) {
  const original = Module._load;
  Module._load = function load(request, ...rest) {
    if (request === 'electron') return electron;
    return original.call(this, request, ...rest);
  };
  try {
    const req = createRequire(import.meta.url);
    delete req.cache[file];
    req(file);
  } finally {
    Module._load = original;
  }
}

async function main() {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'synclife-verify-'));
  try {
    const { electron, rec } = createFakeElectron(userData);
    loadWithFakeElectron(path.join(dist, 'main.cjs'), electron);
    await new Promise((r) => setTimeout(r, 20)); // let whenReady().then run

    check('scheme app:// registered as standard+secure before ready', () => {
      assert.deepEqual(rec.schemes, [
        { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: false, stream: false } },
      ]);
      assert.equal(rec.sandbox, true);
    });
    const win = rec.windows[0];
    check('one hardened window loading app://synclife/index.html; secure-storage protection os passed to the preload', () => {
      assert.equal(rec.windows.length, 1);
      assert.equal(win.loadedUrl, 'app://synclife/index.html');
      const w = win.options.webPreferences;
      assert.equal(w.contextIsolation && w.sandbox && w.webSecurity && !w.nodeIntegration && !w.devTools, true);
      assert.equal(w.preload, path.join(dist, 'preload.cjs'));
      // safeStorage can encrypt (fake Keychain): the preload is told 'os' through argv (ADR-020).
      assert.deepEqual(w.additionalArguments, ['--synclife-secure-protection=os']);
      assert.equal(win.options.titleBarStyle, 'hiddenInset');
    });
    check('navigation, window.open and webviews are blocked', () => {
      let prevented = 0;
      const ev = { preventDefault: () => prevented++ };
      win.webContents.events.get('will-navigate')(ev, 'https://evil.example.test/');
      win.webContents.events.get('will-redirect')(ev, 'file:///etc/passwd');
      win.webContents.events.get('will-attach-webview')(ev);
      win.webContents.events.get('will-navigate')({ ...ev, url: 'app://synclife/index.html' }, 'app://synclife/index.html');
      assert.equal(prevented, 3);
      assert.deepEqual(win.webContents.openHandler({ url: 'https://evil.example.test/' }), { action: 'deny' });
      assert.equal(rec.opened, undefined);
    });
    check('permission, device and request handlers deny by default', () => {
      let granted;
      rec.session.request(null, 'media', (g) => (granted = g), { requestingUrl: 'app://synclife/index.html' });
      assert.equal(granted, false);
      assert.equal(rec.session.check(null, 'notifications', 'app://synclife'), false);
      assert.equal(rec.session.check(null, 'clipboard-sanitized-write', 'app://synclife'), true);
      assert.equal(rec.session.device(), false);
      let response;
      rec.session.beforeRequest.l({ url: 'https://tracker.example.test/x' }, (r) => (response = r));
      assert.deepEqual(response, { cancel: true });
      rec.session.beforeRequest.l({ url: 'app://synclife/app.js' }, (r) => (response = r));
      assert.deepEqual(response, { cancel: false });
    });

    const handler = rec.protocolHandler.h;
    check('protocol handler registered for app', () => assert.equal(rec.protocolHandler.scheme, 'app'));
    const distOcr = existsSync(path.join(dist, 'ui', 'ocr'));
    const csp = await verifyVariant(handler, distOcr, 'dist');
    const traversal = await handler({ url: 'app://synclife/..%2f..%2fpackage.json', method: 'GET' });
    check('path traversal outside dist/ui refused', () => assert.equal(traversal.status, 403));
    const preloadSource = await readFile(path.join(dist, 'preload.cjs'), 'utf8');
    const mainSource = await readFile(path.join(dist, 'main.cjs'), 'utf8');
    check(`preload (${preloadSource.length} bytes) and main bundles carry no OCR engine code`, () => {
      assert.doesNotMatch(preloadSource + mainSource, /TesseractWasmSession|installTesseractWorker|WorkerGlobalScope/);
      assert.ok(preloadSource.length < 20_000);
    });

    // Preload + IPC end to end through the built bundles.
    loadWithFakeElectron(path.join(dist, 'preload.cjs'), {
      ...electron,
      ipcRenderer: {
        invoke: async (channel, ...args) => {
          const event = { sender: { id: win.webContents.id }, senderFrame: { url: 'app://synclife/index.html', parent: null } };
          return structuredClone(await rec.handlers.get(channel)(event, ...structuredClone(args)));
        },
      },
    });
    const bridge = rec.exposed.get('synclifeDesktop');
    check('preload exposes exactly one frozen bridge', () => {
      assert.deepEqual([...rec.exposed.keys()], ['synclifeDesktop']);
      assert.ok(Object.isFrozen(bridge));
      assert.equal(bridge.version, 1);
    });
    assert.deepEqual(await bridge.secureSet('auth.session', TOKEN), { ok: true, value: null });
    assert.deepEqual(await bridge.secureGet('auth.session'), { ok: true, value: TOKEN });
    const stored = await readFile(path.join(userData, 'secure-storage.json'), 'utf8');
    check('secure storage round-trips through IPC and is encrypted on disk', () => {
      assert.ok(!stored.includes(TOKEN));
    });
    const untrusted = await rec.handlers.get('synclife:secure:get')(
      { sender: { id: 999 }, senderFrame: { url: 'app://synclife/index.html', parent: null } },
      'auth.session',
    );
    check('IPC from an unknown web contents is refused', () => assert.equal(untrusted.ok, false));
    assert.deepEqual(await bridge.pickFile(['application/pdf']), { ok: true, value: null });
    const sched = await bridge.scheduleNotification({
      id: 'n1',
      title: 'Synthetic',
      body: 'Synthetic',
      at: new Date(Date.now() + 3_600_000).toISOString().replace(/\.\d+Z$/, 'Z'),
      privacy: 'hide-details',
    });
    check('dialog cancel and notification scheduling work through IPC', () => assert.equal(sched.ok, true));
    await bridge.cancelNotification('n1');
    await bridge.secureClear();

    // The other variant, built into a temporary folder with the same build script.
    const otherDir = await mkdtemp(path.join(os.tmpdir(), 'synclife-desktop-variant-'));
    try {
      // Built with a synthetic household server (--connect-src), as a beta candidate is.
      await buildDesktop({ outDir: otherDir, ocr: !distOcr, connectSrc: [TEST_SERVER], quiet: true });
      const fake = createFakeElectron(userData);
      loadWithFakeElectron(path.join(otherDir, 'main.cjs'), fake.electron);
      await new Promise((r) => setTimeout(r, 20));
      const otherHandler = fake.rec.protocolHandler.h;
      const otherCsp = await verifyVariant(otherHandler, !distOcr, 'temporary build');
      const decide = (url) => new Promise((resolve) => fake.rec.session.beforeRequest.l({ url }, (r) => resolve(r.cancel)));
      const serverCancelled = await decide(`${TEST_SERVER}/v1/sync`);
      const elsewhereCancelled = await decide('https://elsewhere.example.test/v1/sync');
      check(`[temporary build] household server from --connect-src (${TEST_SERVER}): in connect-src and let through by the request filter; any other origin blocked by both`, () => {
        assert.match(otherCsp, /connect-src 'self' https:\/\/sync\.example\.test;/);
        assert.equal(serverCancelled, false);
        assert.equal(elsewhereCancelled, true);
      });
      if (withBrowser) {
        await verifyInBrowser([
          { label: 'dist', handler, csp, ocr: distOcr, screenshot: screenshotPath },
          { label: 'temporary build', handler: otherHandler, csp: otherCsp, ocr: !distOcr },
        ]);
      }
    } finally {
      await rm(otherDir, { recursive: true, force: true });
    }

    // Bundled fonts: a build whose UI ships a font the way Stream A's bundle will ship Inter
    // (fonts/ + licence + @font-face), served by the real protocol handler.
    const fontDir = await mkdtemp(path.join(os.tmpdir(), 'synclife-desktop-font-'));
    try {
      const ui = await tsImport('../../../packages/platform/tooling/ui-bundle.ts', import.meta.url);
      const uiDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../ui/dist');
      const realFonts = (await ui.listUiBundleFiles(uiDist)).filter(ui.isFontFile);
      const realFamilies = ui.declaredFontFamilies(await readFile(path.join(uiDist, 'app.css'), 'utf8'));
      const fontUi = await ui.makeUiBundleWithFont(uiDist, path.join(fontDir, 'ui'));
      await buildDesktop({ uiDist: fontUi.uiDist, outDir: path.join(fontDir, 'out'), ocr: false, quiet: true });
      const fake = createFakeElectron(userData);
      loadWithFakeElectron(path.join(fontDir, 'out', 'main.cjs'), fake.electron);
      await new Promise((r) => setTimeout(r, 20));
      const fontHandler = fake.rec.protocolHandler.h;
      const font = await fontHandler({ url: `app://synclife/${fontUi.fontFile}`, method: 'GET' });
      const licence = await fontHandler({ url: `app://synclife/${fontUi.licenceFile}`, method: 'GET' });
      const notices = await fontHandler({ url: 'app://synclife/SHELL-NOTICES.txt', method: 'GET' });
      const noticesText = await notices.text();
      check('fonts in fonts/ ship in the app with their licence and are served by app:// with a font content type and nosniff; shell notices present', () => {
        assert.equal(font.status, 200);
        assert.equal(font.headers.get('content-type'), 'font/otf');
        assert.equal(notices.status, 200);
        assert.match(noticesText, /electron 45\.5\.0 \(MIT\)[\s\S]*LICENSES\.chromium\.html/);
        assert.equal(font.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(licence.status, 200);
      });
      if (withBrowser) {
        const c = await ocrChecks();
        const browser = await launchChrome();
        const foreign = await c.startForeignServer();
        const server = await serveHandler(fontHandler, c.PROBE_SCRIPT, c.PROBE_PATH);
        try {
          const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'en-GB', timezoneId: 'Europe/London', userAgent: ELECTRON_UA });
          const page = await context.newPage();
          const watch = c.watchContext(context, page);
          await c.installOcrSpy(page);
          await page.clock.setFixedTime(c.SYNTHETIC_NOW);
          await page.goto(`${server.base}/index.html`);
          await page.waitForSelector('#root > *', { timeout: 10_000 });
          const families = [...realFamilies, ui.FIXTURE_FONT_FAMILY];
          await checkAsync(`fonts load from the app origin under the desktop font-src; a font from elsewhere is refused (bundle's own: ${realFonts.length} files, families ${realFamilies.join(', ') || 'none yet'})`, async () => {
            const r = await c.checkBundledFonts(page, families, foreign.base);
            const requested = c.fontRequests(watch.requests, foreign.base);
            assert.deepEqual(c.fontProblems(r, families, [...realFonts, fontUi.fontFile], server.base, requested), []);
            assert.equal(foreign.hits(), 0);
            return `${requested.map((u) => new URL(u).pathname).join(', ')} loaded; foreign font ${r.foreign}`;
          });
        } finally {
          await browser.close();
          server.close();
          foreign.close();
        }
      }
    } finally {
      await rm(fontDir, { recursive: true, force: true });
    }
    console.log(results.map((r) => `ok - ${r}`).join('\n'));
    console.log(`verify-bundle: ${results.length} checks passed`);
  } finally {
    await rm(userData, { recursive: true, force: true });
  }
}

/** Static checks of one build variant through its own protocol handler. Returns its CSP. */
async function verifyVariant(handler, ocr, label) {
  const { ocrPolicyProblems } = await ocrChecks();
  const variant = ocr ? 'OCR' : 'strict';
  const index = await handler({ url: 'app://synclife/index.html', method: 'GET' });
  const csp = index.headers.get('content-security-policy');
  const html = await index.text();
  check(`[${label}, ${variant}] UI served with a hash-free CSP and nosniff; ${ocr ? "script-src 'self' 'wasm-unsafe-eval'" : "script-src 'self'"}, worker-src 'self', no 'unsafe-eval'`, () => {
    assert.equal(index.status, 200);
    assert.match(csp, ocr ? /default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self';/ : /default-src 'none'; script-src 'self'; style-src 'self';/);
    assert.doesNotMatch(csp, /sha256-|nonce-|'unsafe-eval'|'unsafe-inline'/);
    assert.deepEqual(ocrPolicyProblems(csp, ocr), []);
    assert.equal(index.headers.get('x-content-type-options'), 'nosniff');
  });
  const worker = await handler({ url: 'app://synclife/ocr/rota-ocr-worker.js', method: 'GET' });
  const wasm = await handler({ url: 'app://synclife/ocr/tesseract-core-simd-lstm.wasm', method: 'HEAD' });
  if (ocr) {
    const lang = await handler({ url: 'app://synclife/ocr/eng.traineddata', method: 'HEAD' });
    const escape = await handler({ url: 'app://synclife/ocr/..%2f..%2fmain.cjs', method: 'GET' });
    const outside = await handler({ url: 'app://synclife/tesseract-core-simd-lstm.wasm', method: 'GET' });
    check(`[${label}, OCR] ocr/ served by app:// with the page CSP and nosniff (wasm as application/wasm); meta tag present; no escape from ocr/`, () => {
      assert.match(html, /<meta name="synclife-ocr" content="version=1; path=\.\/ocr\/; builds=simd" \/>/);
      assert.equal(worker.status, 200);
      assert.equal(worker.headers.get('content-security-policy'), csp, 'the worker runs under the same policy');
      assert.equal(worker.headers.get('content-type'), 'text/javascript; charset=utf-8');
      assert.equal(wasm.status, 200);
      assert.equal(wasm.headers.get('content-type'), 'application/wasm');
      assert.equal(wasm.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(lang.headers.get('content-type'), 'application/octet-stream');
      assert.equal(escape.status, 403);
      assert.equal(outside.status, 404);
    });
  } else {
    check(`[${label}, strict] no OCR: no meta tag, ocr/ refused`, () => {
      assert.doesNotMatch(html, /synclife-ocr/);
      assert.equal(worker.status, 404);
      assert.equal(wasm.status, 404);
    });
  }
  return csp;
}

/** Bridges a built protocol handler to http://127.0.0.1 (Chrome cannot load app://). */
async function serveHandler(handler, probeScript, probePath) {
  const server = http.createServer(async (req, res) => {
    if (req.url === probePath) {
      // Test-only CSP probe (never part of a build); the document's policy governs it.
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(probeScript);
      return;
    }
    const response = await handler({ url: `app://synclife${req.url}`, method: req.method });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

async function launchChrome() {
  const { chromium } = await import('playwright');
  try {
    return await chromium.launch();
  } catch {
    return await chromium.launch({ executablePath: process.env.SYNCLIFE_CHROME ?? '/usr/bin/google-chrome' });
  }
}

const ELECTRON_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) SYNC-LIFE/0.1.0 Chrome/142.0.0.0 Electron/45.5.0 Safari/537.36';

/** Loads each variant's UI in Chromium through its real protocol handler. */
async function verifyInBrowser(variants) {
  const c = await ocrChecks();
  const browser = await launchChrome();
  const synthetic = await c.renderSyntheticRota(browser);
  const foreign = await c.startForeignServer();
  try {
    for (const v of variants) {
      const tag = `[${v.label}, ${v.ocr ? 'OCR' : 'strict'}]`;
      const server = await serveHandler(v.handler, c.PROBE_SCRIPT, c.PROBE_PATH);
      // An Electron-like user agent makes the UI reserve its 38 px title bar (App.tsx).
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'en-GB', timezoneId: 'Europe/London', userAgent: ELECTRON_UA });
      const page = await context.newPage();
      const watch = c.watchContext(context, page);
      await c.installOcrSpy(page);
      try {
        await page.clock.setFixedTime(c.SYNTHETIC_NOW);
        const response = await page.goto(`${server.base}/index.html`);
        assert.equal(response.headers()['content-security-policy'], v.csp);
        await page.waitForSelector('#root > *', { timeout: 10_000 });
        await page.getByRole('button').first().waitFor();
        const buttons = await page.getByRole('button').count();
        const look = await page.evaluate(() => ({
          canvas: getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim(),
          titlebar: document.querySelector('.titlebar')?.getBoundingClientRect().height ?? 0,
        }));
        check(`${tag} design tokens applied (--canvas ${look.canvas}) and 38 px title bar reserved`, () => {
          assert.equal(look.canvas.toUpperCase(), '#101622');
          assert.equal(look.titlebar, 38);
        });
        if (v.screenshot) {
          await page.screenshot({ path: v.screenshot });
          results.push(`screenshot saved to ${path.relative(process.cwd(), v.screenshot)}`);
        }
        const violations = await c.cspViolations(page);
        check(`${tag} UI renders under the desktop CSP in Chromium (${buttons} buttons, 0 violations)`, () => {
          assert.deepEqual(violations, []);
          assert.deepEqual(watch.problems, []);
          assert.ok(buttons > 5);
        });
        // DevTools-evaluated code is exempt from CSP, so probe through the DOM instead:
        // an injected inline <script> must not run and must raise a violation.
        const probe = await page.evaluate(async () => {
          const s = document.createElement('script');
          s.textContent = 'window.__inlineRan = true';
          document.head.appendChild(s);
          await new Promise((r) => setTimeout(r, 50));
          return { ran: window.__inlineRan === true, violations: window.__csp };
        });
        check(`${tag} injected inline script is blocked by the CSP`, () => {
          assert.equal(probe.ran, false);
          assert.ok(probe.violations.some((x) => x.startsWith('script-src')));
        });
        await c.openRotaImport(page);
        const label = await c.processingLabel(page);
        if (v.ocr) {
          check(`${tag} the UI finds the shell engine ("Processing: ${label}") and nothing under /ocr/ has loaded yet`, () => {
            assert.equal(label, 'On this device');
            assert.deepEqual(watch.requests.filter((u) => new URL(u).pathname.startsWith('/ocr/')), []);
          });
          // The inline-script probe above logged its (expected) violation; look only at what follows.
          const before = (await c.cspViolations(page)).length;
          const problemsBefore = watch.problems.length;
          const read = await c.readPhotoThroughUi(page, synthetic.png);
          await checkAsync(`${tag} REAL OCR: a synthetic rota photo chosen in Rota Import is prepared and read by the WebAssembly workers under the desktop CSP`, async () => {
            assert.ok(read.ok && read.words, read.error);
            assert.deepEqual(c.missingWords(synthetic.words, read.words), []);
            // ISS-050: one instance of the pinned worker prepares the photo, one recognises it.
            const workers = await c.workerRecords(page);
            assert.deepEqual(c.ocrWorkerProblems(workers, `${server.base}/ocr/rota-ocr-worker.js`, 'wasm'), []);
            return `all ${synthetic.words.length} printed words recognised in ${read.ms} ms; workers: ${c.describeWorkers(workers)}`;
          });
          await checkAsync(`${tag} the UI turns the recognised photo into shifts for review`, async () => {
            assert.equal(read.outcome, 'review');
            const summary = await c.reviewSummary(page);
            assert.equal(summary, `We found ${synthetic.shifts} shifts`);
            return summary;
          });
          const after = await c.cspViolations(page);
          check(`${tag} 0 CSP violations during OCR, no console errors, every request answered by the app's own handler`, () => {
            assert.deepEqual(after.slice(before), []);
            assert.deepEqual(watch.problems.slice(problemsBefore), []);
            assert.deepEqual(watch.requests.filter((u) => !c.isLocalRequest(u, server.base)), []);
          });
          const p = await c.runProbe(page);
          check(`${tag} page policy blocks eval and new Function; WebAssembly compiles (${JSON.stringify(p)})`, () => {
            assert.equal(p.eval, 'EvalError');
            assert.equal(p.fn, 'EvalError');
            assert.equal(p.wasm, 'compiled');
          });
          const cross = await c.crossOriginAttempts(page, foreign.base, `${server.base}/ocr/rota-ocr-worker.js`);
          const v2 = await c.cspViolations(page);
          check(`${tag} code from elsewhere refused (${Object.entries(cross).map(([k, x]) => `${k}: ${x}`).join('; ')}); foreign server never contacted`, () => {
            assert.ok(Object.values(cross).every((x) => x.startsWith('refused')), JSON.stringify(cross));
            assert.equal(foreign.hits(), 0);
            assert.ok(v2.some((x) => x.startsWith('worker-src') && x.includes('blob')));
          });
        } else {
          check(`${tag} without OCR the UI offers the sample only ("Processing: ${label}")`, () => assert.equal(label, 'On this device (sample only)'));
          const p = await c.runProbe(page);
          const v2 = await c.cspViolations(page);
          check(`${tag} strict policy still blocks WebAssembly and eval (${JSON.stringify(p)})`, () => {
            assert.equal(p.wasm, 'CompileError');
            assert.equal(p.eval, 'EvalError');
            assert.equal(p.fn, 'EvalError');
            assert.ok(v2.some((x) => x.startsWith('script-src') && x.endsWith('wasm-eval')), v2.join(' | '));
          });
          check(`${tag} every request answered by the app's own handler`, () => {
            assert.deepEqual(watch.requests.filter((u) => !c.isLocalRequest(u, server.base)), []);
          });
        }
      } finally {
        await context.close();
        server.close();
      }
    }
  } finally {
    foreign.close();
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
