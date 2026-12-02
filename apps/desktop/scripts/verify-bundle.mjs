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
// This checks our wiring, not Electron itself: real-Electron behaviour remains
// unverified until Electron is installed and the app is run on macOS.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import Module, { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
    check('one hardened window loading app://synclife/index.html', () => {
      assert.equal(rec.windows.length, 1);
      assert.equal(win.loadedUrl, 'app://synclife/index.html');
      const w = win.options.webPreferences;
      assert.equal(w.contextIsolation && w.sandbox && w.webSecurity && !w.nodeIntegration && !w.devTools, true);
      assert.equal(w.preload, path.join(dist, 'preload.cjs'));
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
    const index = await handler({ url: 'app://synclife/index.html', method: 'GET' });
    const csp = index.headers.get('content-security-policy');
    check('UI served with a hash-free CSP and nosniff', () => {
      assert.equal(index.status, 200);
      assert.match(csp, /default-src 'none'; script-src 'self'; style-src 'self';/);
      assert.doesNotMatch(csp, /sha256-|nonce-|unsafe-/);
      assert.equal(index.headers.get('x-content-type-options'), 'nosniff');
    });
    const traversal = await handler({ url: 'app://synclife/..%2f..%2fpackage.json', method: 'GET' });
    check('path traversal outside dist/ui refused', () => assert.equal(traversal.status, 403));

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

    if (withBrowser) await verifyInBrowser(handler, csp);
    console.log(results.map((r) => `ok - ${r}`).join('\n'));
    console.log(`verify-bundle: ${results.length} checks passed`);
  } finally {
    await rm(userData, { recursive: true, force: true });
  }
}

/** Serves dist/ui through the real protocol handler over HTTP and loads it in Chromium. */
async function verifyInBrowser(handler, csp) {
  const { chromium } = await import('playwright');
  const server = http.createServer(async (req, res) => {
    const response = await handler({ url: `app://synclife${req.url}`, method: req.method });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch();
  try {
    // An Electron-like user agent makes the UI reserve its 38 px title bar (App.tsx).
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      colorScheme: 'dark',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) SYNC-LIFE/0.1.0 Chrome/142.0.0.0 Electron/45.5.0 Safari/537.36',
    });
    const problems = [];
    page.on('console', (m) => {
      if (m.type() === 'error' || /Content Security Policy/i.test(m.text())) problems.push(m.text());
    });
    page.on('pageerror', (e) => problems.push(String(e)));
    await page.addInitScript(() => {
      window.__cspViolations = [];
      document.addEventListener('securitypolicyviolation', (e) =>
        window.__cspViolations.push(`${e.violatedDirective} ${e.blockedURI}`),
      );
    });
    const response = await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    assert.equal(response.headers()['content-security-policy'], csp);
    await page.waitForSelector('#root > *', { timeout: 10_000 });
    await page.getByRole('button').first().waitFor();
    const violations = await page.evaluate(() => window.__cspViolations);
    const buttons = await page.getByRole('button').count();
    const look = await page.evaluate(() => ({
      canvas: getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim(),
      titlebar: document.querySelector('.titlebar')?.getBoundingClientRect().height ?? 0,
    }));
    check(`design tokens applied (--canvas ${look.canvas}) and 38 px title bar reserved`, () => {
      assert.equal(look.canvas.toUpperCase(), '#101622');
      assert.equal(look.titlebar, 38);
    });
    if (screenshotPath) {
      await page.screenshot({ path: screenshotPath });
      results.push(`screenshot saved to ${path.relative(process.cwd(), screenshotPath)}`);
    }
    check(`UI renders under the desktop CSP in Chromium (${buttons} buttons, 0 violations)`, () => {
      assert.deepEqual(violations, []);
      assert.deepEqual(problems, []);
      assert.ok(buttons > 5);
    });
    // DevTools-evaluated code is exempt from CSP, so probe through the DOM instead:
    // an injected inline <script> must not run and must raise a violation.
    const probe = await page.evaluate(async () => {
      const s = document.createElement('script');
      s.textContent = 'window.__inlineRan = true';
      document.head.appendChild(s);
      await new Promise((r) => setTimeout(r, 50));
      return { ran: window.__inlineRan === true, violations: window.__cspViolations };
    });
    check('injected inline script is blocked by the CSP', () => {
      assert.equal(probe.ran, false);
      assert.ok(probe.violations.some((v) => v.startsWith('script-src')));
    });
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
