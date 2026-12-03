// Verifies the BUILT mobile web folder (apps/mobile/dist/web as scripts/build-web.ts makes it)
// in headless Chrome under its real Content-Security-Policy (ISS-053, ISS-058, ISS-029).
// Needs apps/ui/dist (`npm run build`).
//   node --import tsx apps/mobile/scripts/verify-mobile.ts
// Chrome: Playwright's Chromium if installed, else $SYNCLIFE_CHROME or /usr/bin/google-chrome.
//
// What it emulates (Capacitor 8.6.3, read from its source; see src/csp.ts):
//   - the Android document origin https://localhost (androidScheme https): every request to
//     it is answered from the built folder, with no response CSP, as WebViewLocalServer does;
//   - the native bridge: a stub that sets window.Capacitor (isNativePlatform, getPlatform,
//     PluginHeaders, nativePromise) and answers plugin calls in the page, injected either at
//     document start (WebViewCompat.addDocumentStartJavaScript; here addInitScript, which a
//     page CSP does not govern either) or, as on WebViews without DOCUMENT_START_SCRIPT, as an
//     inline <script> placed right after <head> (exactly what JSInjector does).
// What only a device can confirm: listed in docs/platform/DEVICE-TEST-PLAN.md.
import { declaredFontFamilies, isFontFile, listUiBundleFiles, makeUiBundleWithFont, FIXTURE_FONT_FAMILY } from '../../../packages/platform/tooling/ui-bundle';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  crossOriginAttempts,
  cspViolations,
  installOcrSpy,
  isLocalRequest,
  missingWords,
  ocrPolicyProblems,
  openRotaImport,
  parseCsp,
  processingLabel,
  PROBE_PATH,
  PROBE_SCRIPT,
  readPhotoThroughUi,
  renderSyntheticRota,
  reviewSummary,
  runProbe,
  startForeignServer,
  SYNTHETIC_NOW,
  syntheticWordsNormalised,
  watchContext,
  workerRecords,
  checkBundledFonts,
  fontProblems,
  fontRequests,
  ocrWorkerProblems,
  describeWorkers,
  type Watch,
} from '../../../packages/platform/tooling/shell-ocr-checks';
import { buildMobileWeb, type MobileWebBuild } from './build-web';

const MOBILE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UI_DIST = path.join(MOBILE_ROOT, '../ui/dist');
const REPO = path.resolve(MOBILE_ROOT, '../..');
const APPROVED = path.join(REPO, 'docs/design/approved');
/** Android document origin. */
const APP = 'https://localhost';
/** iOS document origin, listed in the policy next to 'self'. */
const IOS_ORIGIN = 'capacitor://localhost';
/** A synthetic household server origin given at build time. */
const SERVER = 'https://sync.example.test';

const results: { name: string; ok: boolean; detail?: string }[] = [];
let failures = 0;
async function check(name: string, fn: () => Promise<string | void>): Promise<void> {
  try {
    const detail = (await fn()) ?? undefined;
    results.push({ name, ok: true, ...(detail ? { detail } : {}) });
    console.log(`  ✓ ${name}${detail ? ` (${detail})` : ''}`);
  } catch (error) {
    failures++;
    const detail = String((error as Error)?.message ?? error).split('\n')[0];
    results.push({ name, ok: false, detail });
    console.log(`  ✗ ${name}\n      ${detail}`);
  }
}
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const MIME: Record<string, string> = {
  '.woff2': 'font/woff2',
  '.otf': 'font/otf',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

// ------------------------------------------------------------------ native bridge stub

type Plugins = Record<string, string[]>;
const SECURE_STORAGE: Plugins = { SecureStorage: ['internalSetItem', 'internalGetItem', 'internalRemoveItem', 'internalClearItemsWithPrefix', 'internalGetPrefixedKeys', 'setSynchronizeKeychain'] };
const FILESYSTEM: Plugins = { Filesystem: ['writeFile', 'deleteFile', 'rmdir', 'readFile'] };
const MLKIT: Plugins = { TextRecognition: ['processImage'] };

/**
 * Page-side stand-in for Capacitor's injected bridge and the native plugins. The answers
 * follow the plugins' native code: SecureStorage (@aparajita 8.0.1) keeps prefixed keys,
 * Filesystem writes base64 to a cache path and returns its file URI, ML Kit returns
 * blocks/lines/elements with pixel boxes of the image it was given (here: the synthetic
 * sample's words, scaled to that image's PNG size).
 */
function bridgeStub(plugins: Plugins): string {
  const headers = Object.entries(plugins).map(([name, methods]) => ({ name, methods: methods.map((m) => ({ name: m, rtype: 'promise' })) }));
  return `(() => {
  const headers = ${JSON.stringify(headers)};
  const words = ${JSON.stringify(syntheticWordsNormalised())};
  const calls = [];
  const store = new Map();
  const files = new Map();
  const pngSize = (b64) => {
    const bin = atob(b64.slice(0, 64));
    const at = (i) => (bin.charCodeAt(i) << 24) | (bin.charCodeAt(i + 1) << 16) | (bin.charCodeAt(i + 2) << 8) | bin.charCodeAt(i + 3);
    return bin.slice(1, 4) === 'PNG' ? { width: at(16) >>> 0, height: at(20) >>> 0 } : { width: 1000, height: 300 };
  };
  const native = {
    'SecureStorage.internalSetItem': (o) => { store.set(o.prefixedKey, o.data); },
    'SecureStorage.internalGetItem': (o) => ({ data: store.has(o.prefixedKey) ? store.get(o.prefixedKey) : null }),
    'SecureStorage.internalRemoveItem': (o) => ({ success: store.delete(o.prefixedKey) }),
    'SecureStorage.internalClearItemsWithPrefix': (o) => { for (const k of [...store.keys()]) if (k.startsWith(o.prefix)) store.delete(k); },
    'Filesystem.writeFile': (o) => { const uri = 'file:///data/user/0/synthetic.app/cache/' + o.path; files.set(uri, o.data); return { uri }; },
    'Filesystem.deleteFile': (o) => { for (const k of [...files.keys()]) if (k.endsWith('/' + o.path)) files.delete(k); },
    'Filesystem.rmdir': () => undefined,
    'TextRecognition.processImage': (o) => {
      const data = files.get(o.path);
      if (!data) throw new Error('File does not exist');
      const { width, height } = pngSize(data);
      const elements = words.map((w) => ({ text: w.text, boundingBox: { left: Math.round(w.x0 * width), top: Math.round(w.y0 * height), right: Math.round(w.x1 * width), bottom: Math.round(w.y1 * height) } }));
      return { text: words.map((w) => w.text).join(' '), blocks: [{ text: '', lines: [{ text: '', elements }] }] };
    },
  };
  window.Capacitor = {
    DEBUG: false,
    isLoggingEnabled: false,
    Plugins: {},
    PluginHeaders: headers,
    isNativePlatform: () => true,
    getPlatform: () => 'android',
    nativePromise: (plugin, method, options) => new Promise((resolve, reject) => {
      calls.push({ plugin, method, keys: Object.keys(options || {}).sort(), options: plugin === 'Filesystem' ? { path: options && options.path, directory: options && options.directory } : plugin === 'SecureStorage' ? { prefixedKey: options && options.prefixedKey, prefix: options && options.prefix, sync: options && options.sync, access: options && options.access } : { path: options && options.path } });
      const fn = native[plugin + '.' + method];
      setTimeout(() => { try { resolve(fn ? fn(options) : undefined); } catch (e) { reject(e); } }, 0);
    }),
  };
  window.__native = { calls, store, files };
})();`;
}

/** Capacitor's JSInjector.getInjectedStream: the bridge as an inline script right after <head>. */
export function injectLikeJsInjector(html: string, js: string): string {
  const at = html.indexOf('<head>');
  if (at < 0) throw new Error('no <head>');
  return `${html.slice(0, at + 6)}\n<script type="text/javascript">${js}</script>\n${html.slice(at + 6)}`;
}

// ------------------------------------------------------------------ serving and pages

interface Served {
  away: string[];
  serverHits: string[];
}

async function serve(context: BrowserContext, root: string, inlineBridge?: string): Promise<Served> {
  const served: Served = { away: [], serverHits: [] };
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === APP) {
      if (url.pathname === PROBE_PATH) return route.fulfill({ status: 200, contentType: 'text/javascript', body: PROBE_SCRIPT });
      const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const file = path.resolve(root, rel);
      if (!file.startsWith(root + path.sep)) return route.fulfill({ status: 403, body: 'forbidden' });
      try {
        let body = await readFile(file);
        if (rel === 'index.html' && inlineBridge) body = Buffer.from(injectLikeJsInjector(body.toString('utf8'), inlineBridge));
        return route.fulfill({ status: 200, headers: { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' }, body });
      } catch {
        return route.fulfill({ status: 404, body: 'not found' });
      }
    }
    if (url.origin === SERVER) {
      served.serverHits.push(url.pathname);
      return route.fulfill({ status: 200, headers: { 'content-type': 'application/json', 'access-control-allow-origin': APP }, body: '{"ok":true}' });
    }
    served.away.push(url.href);
    return route.abort();
  });
  return served;
}

interface Shell {
  context: BrowserContext;
  page: Page;
  watch: Watch;
  served: Served;
}

async function launch(): Promise<Browser> {
  try {
    return await chromium.launch();
  } catch {
    return await chromium.launch({ executablePath: process.env.SYNCLIFE_CHROME ?? '/usr/bin/google-chrome' });
  }
}

async function openShell(browser: Browser, root: string, opts: { plugins?: Plugins; inline?: boolean; mobile?: boolean } = {}): Promise<Shell> {
  const context = await browser.newContext(
    opts.mobile
      ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'light', locale: 'en-GB', timezoneId: 'Europe/London', reducedMotion: 'reduce' }
      : { viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'en-GB', timezoneId: 'Europe/London', reducedMotion: 'reduce' },
  );
  const page = await context.newPage();
  const watch = watchContext(context, page);
  await installOcrSpy(page);
  const stub = opts.plugins ? bridgeStub(opts.plugins) : undefined;
  if (stub && !opts.inline) await page.addInitScript(stub);
  const served = await serve(context, root, stub && opts.inline ? stub : undefined);
  await page.clock.setFixedTime(SYNTHETIC_NOW);
  await page.goto(`${APP}/${opts.mobile ? '' : '#/calendar/month'}`);
  await page.waitForSelector('.app[aria-busy="false"], .welcome-title', { timeout: 15_000 });
  return { context, page, watch, served };
}

const nativeCalls = (page: Page) =>
  page.evaluate(() => (window as unknown as { __native?: { calls: { plugin: string; method: string; keys: string[]; options: Record<string, unknown> }[] } }).__native?.calls ?? []);

// ------------------------------------------------------------------ main

async function main(): Promise<void> {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'synclife-mobile-verify-'));
  const browser = await launch();
  const foreign = await startForeignServer();
  try {
    const ocrBuild: MobileWebBuild = await buildMobileWeb({ outDir: path.join(tmp, 'ocr'), connectSrc: [SERVER], quiet: true });
    const strictBuild: MobileWebBuild = await buildMobileWeb({ outDir: path.join(tmp, 'strict'), ocr: false, connectSrc: [SERVER], quiet: true });
    const synthetic = await renderSyntheticRota(browser);
    console.log(`Mobile builds: OCR (${ocrBuild.files.length} files), strict (${strictBuild.files.length} files)`);

    console.log('\nPolicy (built dist/web/index.html)');
    await check("CSP meta: default-src 'none'; script-src 'self' capacitor://localhost 'wasm-unsafe-eval'; worker-src 'self' capacitor://localhost; no 'unsafe-eval' or 'unsafe-inline'", async () => {
      const problems = [...ocrPolicyProblems(ocrBuild.csp, true, [IOS_ORIGIN]), ...ocrPolicyProblems(strictBuild.csp, false, [IOS_ORIGIN]).map((p) => `strict: ${p}`)];
      assert(problems.length === 0, problems.join('; '));
      const html = await readFile(path.join(ocrBuild.outDir, 'index.html'), 'utf8');
      const meta = html.indexOf('http-equiv="Content-Security-Policy"');
      const firstResource = Math.min(...['<script', '<link'].map((t) => (html.indexOf(t) < 0 ? Infinity : html.indexOf(t))));
      assert(meta > 0 && meta < firstResource && html.indexOf('<meta charset="utf-8" />') < meta, 'policy must follow <meta charset> and precede every script and link');
      assert(!/<script(?![^>]*\ssrc=)[^>]*>/.test(html), 'no inline script in the page');
      return ocrBuild.csp.match(/script-src [^;]+/)?.[0];
    });
    await check('connect-src: the app origins (iOS capacitor://localhost, Android https://localhost) and the household server set at build time, nothing else', async () => {
      const connect = parseCsp(ocrBuild.csp).get('connect-src') ?? [];
      assert(JSON.stringify(connect) === JSON.stringify(["'self'", IOS_ORIGIN, APP, SERVER]), connect.join(' '));
      return connect.join(' ');
    });

    console.log('\nAndroid, bridge injected at document start (addDocumentStartJavaScript), native plugins in the app');
    let shell = await openShell(browser, ocrBuild.outDir, { plugins: { ...SECURE_STORAGE, ...FILESYSTEM, ...MLKIT } });
    try {
      const { page, watch } = shell;
      await check('the app runs under the policy with the bridge present: 0 violations, no console errors', async () => {
        const v = await cspViolations(page);
        assert(v.length === 0 && watch.problems.length === 0, [...v, ...watch.problems].join(' | '));
        assert(await page.evaluate(() => typeof (window as unknown as { Capacitor?: unknown }).Capacitor === 'object'), 'bridge missing');
      });
      await check('Keychain/Keystore store registered (protection os on Android); values reach the native plugin with the synclife_ prefix, sync off and after-first-unlock-this-device-only', async () => {
        const out = await page.evaluate(async () => {
          const s = (window as unknown as { synclifeNativeSecureStorage?: { protection: string; get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void>; delete(k: string): Promise<void>; clear(): Promise<void> } }).synclifeNativeSecureStorage;
          if (!s) return null;
          await s.set('persist:synthetic', 'synthetic-value');
          const read = await s.get('persist:synthetic');
          await s.clear();
          const afterClear = await s.get('persist:synthetic');
          return { protection: s.protection, read, afterClear, frozen: Object.isFrozen(s) };
        });
        assert(out, 'native store not registered');
        assert(out.protection === 'os' && out.read === 'synthetic-value' && out.afterClear === null && out.frozen, JSON.stringify(out));
        const calls = (await nativeCalls(page)).filter((c) => c.plugin === 'SecureStorage');
        // The UI's own demo connection also keeps its session here (synclife_synclife.demo.session).
        const set = calls.find((c) => c.method === 'internalSetItem' && c.options.prefixedKey === 'synclife_persist:synthetic');
        assert(set && set.options.prefixedKey === 'synclife_persist:synthetic' && set.options.sync === false && set.options.access === 3, JSON.stringify(set));
        assert(calls.some((c) => c.method === 'internalClearItemsWithPrefix' && c.options.prefix === 'synclife_'), 'clear by prefix');
        return calls.map((c) => c.method).join(', ');
      });
      await check('the UI finds the native recogniser ("Processing: On this device") and loads nothing under /ocr/', async () => {
        await openRotaImport(page);
        const label = await processingLabel(page);
        assert(label === 'On this device', label);
        assert(!watch.requests.some((u) => new URL(u).pathname.startsWith('/ocr/')), 'OCR assets requested');
        return `Processing: "${label}"`;
      });
      const read = await readPhotoThroughUi(page, synthetic.png).catch((e: Error) => ({ ok: false, words: null, ms: 0, outcome: e.message }));
      await check('a photo chosen in Rota Import is prepared in the worker and recognised natively through the bridge: scratch copy written, read, deleted; the WebAssembly engine never starts', async () => {
        const calls = (await nativeCalls(page)).filter((c) => c.plugin !== 'SecureStorage').map((c) => `${c.plugin}.${c.method}`);
        const i = calls.indexOf('Filesystem.writeFile');
        assert(i >= 0 && calls[i + 1] === 'TextRecognition.processImage' && calls[i + 2] === 'Filesystem.deleteFile', calls.join(', '));
        // ISS-050: the photo is prepared in one instance of the pinned worker; recognition is native.
        const workers = await workerRecords(page);
        const problems = ocrWorkerProblems(workers, `${APP}/ocr/rota-ocr-worker.js`, 'native');
        assert(problems.length === 0, problems.join('; '));
        const ocrRequests = [...new Set(watch.requests.map((u) => new URL(u).pathname).filter((p) => p.startsWith('/ocr/')))];
        assert(ocrRequests.length === 1 && ocrRequests[0] === '/ocr/rota-ocr-worker.js', `OCR files loaded: ${ocrRequests.join(' ')}`);
        const files = await page.evaluate(() => (window as unknown as { __native: { files: Map<string, string> } }).__native.files.size);
        assert(files === 0, `${files} scratch files left`);
        return `${calls.join(' -> ')}; workers: ${describeWorkers(workers)}; UI: ${read.outcome}`;
      });
      await check('0 CSP violations, no console errors, every request answered by the app origin', async () => {
        const v = await cspViolations(page);
        assert(v.length === 0 && watch.problems.length === 0, [...v, ...watch.problems].join(' | '));
        assert(shell.served.away.length === 0, shell.served.away.join(' '));
        return `${watch.requests.length} requests`;
      });
    } finally {
      await shell.context.close();
    }

    console.log('\nAndroid WebView without DOCUMENT_START_SCRIPT: bridge as an inline <script> right after <head> (JSInjector)');
    shell = await openShell(browser, ocrBuild.outDir, { plugins: { ...SECURE_STORAGE }, inline: true });
    try {
      const { page, watch } = shell;
      await check('the inline bridge runs before the policy takes effect (no hash, nonce or unsafe-inline needed): store registered, 0 violations, no console errors', async () => {
        const html = await page.content();
        assert(html.indexOf('window.Capacitor =') < html.indexOf('Content-Security-Policy'), 'bridge must precede the policy');
        const protection = await page.evaluate(() => (window as unknown as { synclifeNativeSecureStorage?: { protection: string } }).synclifeNativeSecureStorage?.protection ?? null);
        assert(protection === 'os', `store ${protection}`);
        const v = await cspViolations(page);
        assert(v.length === 0 && watch.problems.length === 0, [...v, ...watch.problems].join(' | '));
        return 'bridge ran, policy enforced after it';
      });
      await check('an inline script inserted after the policy is blocked (the policy is in force for everything that follows)', async () => {
        const probe = await page.evaluate(async () => {
          const s = document.createElement('script');
          s.textContent = 'window.__inlineRan = true';
          document.head.appendChild(s);
          await new Promise((r) => setTimeout(r, 50));
          return { ran: (window as unknown as { __inlineRan?: boolean }).__inlineRan === true, csp: (window as unknown as { __csp: string[] }).__csp };
        });
        assert(!probe.ran && probe.csp.some((x) => x.startsWith('script-src')), JSON.stringify(probe));
      });
    } finally {
      await shell.context.close();
    }

    console.log('\nWebAssembly OCR fallback (no native recogniser in the app)');
    shell = await openShell(browser, ocrBuild.outDir, { plugins: { ...SECURE_STORAGE } });
    try {
      const { page, watch } = shell;
      await check('the UI finds the shell engine from the OCR meta tag ("Processing: On this device")', async () => {
        await openRotaImport(page);
        const label = await processingLabel(page);
        assert(label === 'On this device', label);
        return `Processing: "${label}"`;
      });
      const read = await readPhotoThroughUi(page, synthetic.png);
      await check('REAL OCR: the synthetic rota photo is prepared and read by the WebAssembly workers under the mobile policy', async () => {
        assert(read.ok && read.words, read.error ?? 'no result');
        const missing = missingWords(synthetic.words, read.words);
        assert(missing.length === 0, `not recognised: ${missing.join(' ')}`);
        // ISS-050: one instance of the pinned worker prepares the photo, one recognises it.
        const workers = await workerRecords(page);
        const problems = ocrWorkerProblems(workers, `${APP}/ocr/rota-ocr-worker.js`, 'wasm');
        assert(problems.length === 0, problems.join('; '));
        return `all ${synthetic.words.length} printed words in ${read.ms} ms; workers: ${describeWorkers(workers)}`;
      });
      await check('the UI turns the photo into shifts for review', async () => {
        assert(read.outcome === 'review', read.outcome);
        return reviewSummary(page);
      });
      await check('0 CSP violations, no console errors, every request answered by the app origin', async () => {
        const v = await cspViolations(page);
        assert(v.length === 0 && watch.problems.length === 0, [...v, ...watch.problems].join(' | '));
        assert(shell.served.away.length === 0 && watch.requests.every((u) => isLocalRequest(u, APP)), shell.served.away.join(' '));
        return `${watch.requests.length} requests`;
      });
      await check('eval and new Function blocked (same-origin probe script); WebAssembly compiles', async () => {
        const p = await runProbe(page);
        assert(p.eval === 'EvalError' && p.fn === 'EvalError' && p.wasm === 'compiled', JSON.stringify(p));
        return JSON.stringify(p);
      });
      await check('code from elsewhere refused: blob: worker, worker from another origin, OCR core from another origin; the foreign server is never contacted', async () => {
        const r = await crossOriginAttempts(page, foreign.base, `${APP}/ocr/rota-ocr-worker.js`);
        assert(r.blobWorker.startsWith('refused') && r.foreignWorker.startsWith('refused') && r.foreignCore.startsWith('refused'), JSON.stringify(r));
        const v = await cspViolations(page);
        assert(v.some((x) => x.startsWith('worker-src') && x.includes('blob')), v.join(' | '));
        // The OCR worker has no policy of its own (meta-only delivery, as in the app), so a direct
        // importScripts inside it is not a CSP question; here the http test server is also refused as
        // mixed content. The guard is the worker's same-origin check on the core URL (asserted above).
        return `blob ${r.blobWorker}; foreign worker ${r.foreignWorker}; foreign core ${r.foreignCore}; importScripts inside the worker (reported only): ${r.foreignImport}`;
      });
      await check('connect-src: the build-time household server is reachable, any other origin is refused by the policy before a request is made', async () => {
        const out = await page.evaluate(async ([server]) => {
          const ok = await fetch(`${server}/v1/health`).then((r) => r.status, (e: Error) => e.name);
          const other = await fetch('https://elsewhere.example.test/collect').then((r) => r.status, (e: Error) => e.name);
          return { ok, other };
        }, [SERVER] as const);
        const v = await cspViolations(page);
        assert(out.ok === 200 && out.other === 'TypeError', JSON.stringify(out));
        assert(v.some((x) => x.startsWith('connect-src') && x.includes('elsewhere.example.test')), v.join(' | '));
        assert(!shell.served.away.some((u) => u.includes('elsewhere')), 'the refused request reached the network layer');
        return `server ${out.ok}, elsewhere refused (connect-src)`;
      });
    } finally {
      await shell.context.close();
    }

    console.log('\nBundled fonts (self-hosted, SIL OFL)');
    {
      const real = await listUiBundleFiles(UI_DIST);
      const realFamilies = declaredFontFamilies(await readFile(path.join(UI_DIST, 'app.css'), 'utf8'));
      const foreignFonts = await startForeignServer();
      // The app's own bundle: whatever fonts it ships must load from the app.
      shell = await openShell(browser, ocrBuild.outDir, { plugins: { ...SECURE_STORAGE } });
      try {
        const { page, watch } = shell;
        await check(`the UI bundle's own fonts load from the app (${real.filter(isFontFile).length} font files, families: ${realFamilies.join(', ') || 'none yet'})`, async () => {
          for (const f of real.filter((x) => x.startsWith('fonts/') || isFontFile(x))) assert((await readFile(path.join(ocrBuild.outDir, f))).length > 0, `${f} not in the web folder`);
          const r = await checkBundledFonts(page, realFamilies, foreignFonts.base);
          const problems = fontProblems(r, realFamilies, real.filter(isFontFile), APP, fontRequests(watch.requests, foreignFonts.base));
          assert(problems.length === 0, problems.join('; '));
          return `foreign font ${r.foreign}`;
        });
      } finally {
        await shell.context.close();
      }
      // The same build with a font shipped as Stream A's bundle will ship it (fonts/ + licence + @font-face).
      const fontUi = await makeUiBundleWithFont(UI_DIST, path.join(tmp, 'ui-font'));
      const fontBuild = await buildMobileWeb({ uiDist: fontUi.uiDist, outDir: path.join(tmp, 'font'), ocr: false, quiet: true });
      shell = await openShell(browser, fontBuild.outDir, { plugins: { ...SECURE_STORAGE } });
      try {
        const { page, watch } = shell;
        await check('a font in fonts/ ships with its licence and loads from the app origin under font-src; a font from elsewhere is refused', async () => {
          for (const f of [fontUi.fontFile, fontUi.licenceFile]) assert((await readFile(path.join(fontBuild.outDir, f))).length > 0, `${f} not in the web folder`);
          const r = await checkBundledFonts(page, [FIXTURE_FONT_FAMILY], foreignFonts.base);
          const problems = fontProblems(r, [FIXTURE_FONT_FAMILY], [fontUi.fontFile], APP, fontRequests(watch.requests, foreignFonts.base));
          assert(problems.length === 0, problems.join('; '));
          assert(foreignFonts.hits() === 0, 'the foreign font server was contacted');
          return `${fontRequests(watch.requests, foreignFonts.base).map((u) => new URL(u).pathname).join(', ')} loaded; foreign font ${r.foreign}`;
        });
      } finally {
        await shell.context.close();
        foreignFonts.close();
      }
    }

    console.log('\nStrict build (--no-ocr), no native recogniser');
    shell = await openShell(browser, strictBuild.outDir, { plugins: { ...SECURE_STORAGE } });
    try {
      const { page, watch } = shell;
      await check('no OCR available: "Processing: On this device (sample only)"; ocr/ not served; 0 violations while running', async () => {
        await openRotaImport(page);
        const label = await processingLabel(page);
        assert(label === 'On this device (sample only)', label);
        const v = await cspViolations(page);
        assert(v.length === 0 && watch.problems.length === 0, [...v, ...watch.problems].join(' | '));
        // Last, because the browser logs the (expected) 404.
        const status = await page.evaluate(() => fetch('/ocr/rota-ocr-worker.js').then((r) => r.status));
        assert(status === 404, `ocr/ status ${status}`);
        return `Processing: "${label}"`;
      });
      await check('the strict policy still blocks WebAssembly and eval', async () => {
        const p = await runProbe(page);
        const v = await cspViolations(page);
        assert(p.wasm === 'CompileError' && p.eval === 'EvalError' && p.fn === 'EvalError', JSON.stringify(p));
        assert(v.some((x) => x.startsWith('script-src') && x.endsWith('wasm-eval')), v.join(' | '));
        return JSON.stringify(p);
      });
    } finally {
      await shell.context.close();
    }

    console.log('\nAppearance');
    shell = await openShell(browser, ocrBuild.outDir, { plugins: { ...SECURE_STORAGE, ...FILESYSTEM, ...MLKIT }, mobile: true });
    try {
      await check('mobile-light-01-welcome.png: the mobile shell (policy, bridge, native-shell.js) renders the approved screen (visual gate metric)', async () => {
        await shell.page.waitForTimeout(120);
        const png = await shell.page.screenshot();
        const lib = (await import(path.join(REPO, 'apps/ui/scripts/visual-lib.mjs'))) as {
          comparePng(a: Buffer, b: Buffer): { pass: boolean; diffPixels: number; ratio: number; sizeMismatch: boolean };
        };
        const r = lib.comparePng(png, await readFile(path.join(APPROVED, 'mobile-light-01-welcome.png')));
        assert(r.pass, `${r.diffPixels} px differ (${(r.ratio * 100).toFixed(3)}%)${r.sizeMismatch ? ', size differs' : ''}`);
        assert((await cspViolations(shell.page)).length === 0, 'violations');
        return `${r.diffPixels} px differ`;
      });
    } finally {
      await shell.context.close();
    }
  } finally {
    foreign.close();
    await browser.close();
    await rm(tmp, { recursive: true, force: true });
  }
  console.log(`\nverify-mobile: ${results.length - failures} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
