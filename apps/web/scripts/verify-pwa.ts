// Verifies the PWA build in headless Chromium (Playwright). Needs apps/ui/dist
// (`npm run build`). Builds three PWA variants into a temp folder (the default
// build with on-device OCR, a second version of it for the update flow, and the
// strict --no-ocr build), serves them on 127.0.0.1 (a secure context) with the
// build's _headers, and checks:
//   manifest and icons, installability (Chrome's own checks), CSP (meta + header)
//   with zero violations, service-worker registration, offline reload, that API
//   responses and images are never cached, the update flow, the install hook,
//   Day/Night theme-color, appearance against docs/design/approved (and against
//   the plain UI bundle as a control), and ADR-014: REAL OCR of a synthetic rota
//   through the UI under the OCR build's policy, OCR files loaded on first use and
//   then cached only after verification (offline reads, tampered copies refused),
//   no request leaving the origin, no 'unsafe-eval', worker-src 'self', code from
//   other origins refused, and the strict build still blocking WebAssembly.
//   node --import tsx apps/web/scripts/verify-pwa.ts [--screenshots]
// Chrome: Playwright's Chromium if installed, else $SYNCLIFE_CHROME or /usr/bin/google-chrome.
// --screenshots also writes the offline render to docs/platform/screenshots/ (the other
// screens match docs/design/approved, so they are not duplicated).
import { declaredFontFamilies, isFontFile, listUiBundleFiles, makeUiBundleWithFont, FIXTURE_FONT_FAMILY } from '../../../packages/platform/tooling/ui-bundle';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile, appendFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { buildPwa, type BuildResult } from './build';
import { buildWebCsp } from '../src/csp';
import { pngSize } from '../src/icons';
import { OCR_CACHE_PREFIX } from '../src/sw-logic';
import { UI_ROOT, WEB_ROOT } from '../src/ui-sources';
import {
  crossOriginAttempts,
  cspViolations,
  installOcrSpy,
  isLocalRequest,
  missingWords,
  ocrPolicyProblems,
  openRotaImport,
  processingLabel,
  PROBE_PATH,
  PROBE_SCRIPT,
  readPhotoThroughUi,
  renderSyntheticRota,
  reviewSummary,
  runProbe,
  startForeignServer,
  watchContext,
  workerRecords,
  checkBundledFonts,
  fontProblems,
  fontRequests,
  ocrWorkerProblems,
  describeWorkers,
  type UiRead,
} from '../../../packages/platform/tooling/shell-ocr-checks';

const REPO = path.resolve(WEB_ROOT, '../..');
const APPROVED = path.join(REPO, 'docs/design/approved');
const SHOTS = path.join(REPO, 'docs/platform/screenshots');
const takeShots = process.argv.includes('--screenshots');
const FIXED_NOW = new Date('2026-12-01T10:30:00Z');
/**
 * Share of pixels allowed to differ. Two renders of the plain UI bundle on the desktop
 * month screen already differ by ~17 px (0.0013%, header text anti-aliasing), so an
 * exact match is not a stable criterion; 0.1% still catches any visible change.
 */
const MAX_MISMATCH = 0.001;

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

// ------------------------------------------------------------------ server
const MIME: Record<string, string> = {
  '.woff2': 'font/woff2',
  '.otf': 'font/otf',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};
/** A tiny synthetic PNG standing in for a rota image (never cached). */
const PROBE_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function parseHeaders(text: string): Map<string, Record<string, string>> {
  const rules = new Map<string, Record<string, string>>();
  let current: Record<string, string> | undefined;
  for (const line of text.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    if (!line.startsWith(' ')) {
      current = {};
      rules.set(line.trim(), current);
    } else if (current) {
      const i = line.indexOf(':');
      current[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
    }
  }
  return rules;
}

interface Served {
  base: string;
  setRoot(dir: string): Promise<void>;
  apiHits: () => number;
  close(): void;
}

async function serve(initialRoot: string, opts: { useHeadersFile: boolean; csp?: string }): Promise<Served> {
  let root = initialRoot;
  let headerRules = new Map<string, Record<string, string>>();
  let apiHits = 0;
  const loadRules = async () => {
    headerRules = opts.useHeadersFile ? parseHeaders(await readFile(path.join(root, '_headers'), 'utf8')) : new Map();
  };
  await loadRules();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/api/probe') {
      apiHits++;
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' }).end(JSON.stringify({ hit: apiHits }));
      return;
    }
    if (url.pathname === '/rota-probe.png') {
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=3600' }).end(PROBE_PNG);
      return;
    }
    if (url.pathname === PROBE_PATH) {
      // Test-only CSP probe (not part of any build); the document's policy governs it.
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', ...(headerRules.get('/*') ?? {}) }).end(PROBE_SCRIPT);
      return;
    }
    const rel = url.pathname === '/' ? 'index.html' : path.normalize(decodeURIComponent(url.pathname)).replace(/^\/+/, '');
    const file = path.join(root, rel);
    if (!file.startsWith(root) || rel === '_headers') return void res.writeHead(404).end('not found');
    try {
      const body = await readFile(file);
      const headers: Record<string, string> = { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', ...(opts.csp ? { 'content-security-policy': opts.csp } : {}) };
      Object.assign(headers, headerRules.get('/*') ?? {}, headerRules.get(url.pathname) ?? {});
      res.writeHead(200, headers).end(req.method === 'HEAD' ? undefined : body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    base: `http://127.0.0.1:${port}`,
    setRoot: async (dir) => {
      root = dir;
      await loadRules();
    },
    apiHits: () => apiHits,
    close: () => server.close(),
  };
}

// ------------------------------------------------------------------ helpers
async function launch(): Promise<Browser> {
  try {
    return await chromium.launch();
  } catch {
    return await chromium.launch({ executablePath: process.env.SYNCLIFE_CHROME ?? '/usr/bin/google-chrome' });
  }
}

interface ViewSpec {
  width: number;
  height: number;
  scheme: 'dark' | 'light';
  mobile?: boolean;
}

async function newContext(browser: Browser, v: ViewSpec): Promise<BrowserContext> {
  return browser.newContext({
    viewport: { width: v.width, height: v.height },
    deviceScaleFactor: v.mobile ? 2 : 1,
    isMobile: v.mobile ?? false,
    hasTouch: v.mobile ?? false,
    colorScheme: v.scheme,
    locale: 'en-GB',
    timezoneId: 'Europe/London',
    reducedMotion: 'reduce',
  });
}

function watchProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (m) => {
    // The offline checks fail requests on purpose; Chrome logs each as ERR_INTERNET_DISCONNECTED.
    if (/net::ERR_INTERNET_DISCONNECTED/.test(m.text())) return;
    if (m.type() === 'error' || m.type() === 'warning' || /Content Security Policy/i.test(m.text())) problems.push(`console ${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  return problems;
}

async function openApp(page: Page, url: string): Promise<void> {
  await page.clock.setFixedTime(FIXED_NOW);
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await page.goto(url);
  await page.waitForSelector('.app[aria-busy="false"], .welcome-title', { timeout: 15_000 });
}

/** Like openApp, for pages that use installOcrSpy (which records CSP violations itself). */
async function go(page: Page, url: string): Promise<void> {
  await page.clock.setFixedTime(FIXED_NOW);
  await page.goto(url);
  await page.waitForSelector('.app[aria-busy="false"], .welcome-title', { timeout: 15_000 });
}
async function reloadApp(page: Page): Promise<void> {
  await page.reload();
  await page.waitForSelector('.app[aria-busy="false"], .welcome-title', { timeout: 15_000 });
}

async function screenshot(page: Page): Promise<Buffer> {
  await page.waitForTimeout(120);
  await page.evaluate(() => document.querySelectorAll<HTMLElement>('.toast').forEach((t) => (t.style.visibility = 'hidden')));
  return page.screenshot();
}

/** Pixel comparison in a CSP-free blank page: share of pixels whose RGBA differs. */
interface PngDiff {
  mismatch: number;
  diff: number;
  pixels: number;
  sizeMatch: boolean;
  /** Bounding box of the differing pixels (null when identical). */
  box: { x0: number; y0: number; x1: number; y1: number } | null;
  /** Differing pixels outside the given region (0 when no region was given). */
  outside: number;
}

/**
 * Against docs/design/approved, use the visual gate's own metric (apps/ui/scripts/visual-lib.mjs,
 * ADR-018): a pixel differs only when a channel is off by more than 24. CI renders with the
 * official Chrome for Testing build of the baseline's version, whose anti-aliasing of rotated text
 * differs by a few levels from the baseline machine's build (CI run 46810004320). Two renders from
 * the same run (PWA vs plain bundle) are still compared exactly (threshold 0).
 */
const BASELINE_CHANNEL_THRESHOLD = 24;
/** Share of pixels allowed to differ outside an expected region (the visual gate's ratio). */
const MAX_OUTSIDE_REGION = 0.0002;

interface Region { x: number; y: number; width: number; height: number }

async function comparePngs(browser: Browser, a: Buffer, b: Buffer, opts: { channelThreshold?: number; region?: Region | null } = {}): Promise<PngDiff> {
  const page = await browser.newPage();
  // tsx (esbuild keepNames) wraps named inner functions in __name(); provide it in the page.
  await page.evaluate('globalThis.__name = globalThis.__name || ((f) => f)');
  try {
    return await page.evaluate(
      async ([da, db, threshold, region]) => {
        const load = (src: string) =>
          new Promise<HTMLImageElement>((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('decode failed'));
            img.src = src;
          });
        const [ia, ib] = await Promise.all([load(da), load(db)]);
        if (ia.naturalWidth !== ib.naturalWidth || ia.naturalHeight !== ib.naturalHeight) return { mismatch: 1, diff: -1, pixels: 0, sizeMatch: false, box: null, outside: -1 };
        const read = (img: HTMLImageElement) => {
          const c = document.createElement('canvas');
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          const ctx = c.getContext('2d', { willReadFrequently: true })!;
          ctx.drawImage(img, 0, 0);
          return ctx.getImageData(0, 0, c.width, c.height).data;
        };
        const pa = read(ia);
        const pb = read(ib);
        let diff = 0;
        let outside = 0;
        let box: { x0: number; y0: number; x1: number; y1: number } | null = null;
        const width = ia.naturalWidth;
        for (let i = 0; i < pa.length; i += 4) {
          const delta = Math.max(Math.abs(pa[i]! - pb[i]!), Math.abs(pa[i + 1]! - pb[i + 1]!), Math.abs(pa[i + 2]! - pb[i + 2]!), Math.abs(pa[i + 3]! - pb[i + 3]!));
          if (delta > threshold) {
            diff++;
            const x = (i / 4) % width;
            const y = Math.floor(i / 4 / width);
            box = box ? { x0: Math.min(box.x0, x), y0: Math.min(box.y0, y), x1: Math.max(box.x1, x), y1: Math.max(box.y1, y) } : { x0: x, y0: y, x1: x, y1: y };
            if (region && !(x >= region.x && y >= region.y && x <= region.x + region.width && y <= region.y + region.height)) outside++;
          }
        }
        const pixels = pa.length / 4;
        return { mismatch: diff / pixels, diff, pixels, sizeMatch: true, box, outside };
      },
      [`data:image/png;base64,${a.toString('base64')}`, `data:image/png;base64,${b.toString('base64')}`, opts.channelThreshold ?? 0, opts.region ?? null] as const,
    );
  } finally {
    await page.close();
  }
}

const pct = (x: number) => `${(x * 100).toFixed(3)}%`;
const px = (r: { diff: number; pixels: number }) => `${r.diff} of ${r.pixels} px`;

// ------------------------------------------------------------------ main
async function main(): Promise<void> {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'synclife-pwa-verify-'));
  const browser = await launch();
  const servers: Served[] = [];
  try {
    // Two builds: A from the UI bundle, B from the same bundle with one changed byte of CSS.
    const a: BuildResult = await buildPwa({ outDir: path.join(tmp, 'a'), quiet: true });
    const uiCopy = path.join(tmp, 'ui-b');
    await cp(path.join(UI_ROOT, 'dist'), uiCopy, { recursive: true });
    await appendFile(path.join(uiCopy, 'app.css'), '\n/* update probe */\n');
    const b: BuildResult = await buildPwa({ uiDist: uiCopy, outDir: path.join(tmp, 'b'), quiet: true });
    // The strict variant: no OCR, no WebAssembly.
    const strictBuild: BuildResult = await buildPwa({ outDir: path.join(tmp, 's'), quiet: true, ocr: false });
    assert(a.ocr && b.ocr && !strictBuild.ocr, 'default builds ship OCR; --no-ocr does not');
    console.log(`PWA builds: A ${a.version}, B ${b.version} (${a.precache.length} precached files, OCR ${a.ocr.version}); strict ${strictBuild.version}`);

    const pwa = await serve(a.outDir, { useHeadersFile: true });
    servers.push(pwa);
    // Control: the plain UI bundle under the same strict policy the UI e2e uses.
    const control = await serve(path.join(UI_ROOT, 'dist'), { useHeadersFile: false, csp: buildWebCsp({}, 'header') });
    servers.push(control);

    console.log('\nManifest, icons and policy');
    const ctx = await newContext(browser, { width: 390, height: 844, scheme: 'dark', mobile: true });
    const page = await ctx.newPage();
    const problems = watchProblems(page);
    const startRequests: string[] = [];
    ctx.on('request', (r) => startRequests.push(r.url()));
    await openApp(page, `${pwa.base}/`);
    const manifest = (await (await ctx.request.get(`${pwa.base}/manifest.webmanifest`)).json()) as Record<string, unknown> & { icons: { src: string; sizes: string; type: string; purpose: string }[] };

    await check('manifest parses with name, short_name, start_url, scope, display standalone and Day/Night colours', async () => {
      assert(manifest.name === 'SYNC LIFE' && manifest.short_name === 'SYNC LIFE', 'names');
      assert(manifest.start_url === './' && manifest.scope === './' && manifest.id === './', 'start_url/scope/id');
      assert(manifest.display === 'standalone', 'display');
      assert(manifest.background_color === '#101622' && manifest.theme_color === '#101622', 'Night canvas');
      const served = await (await ctx.request.get(`${pwa.base}/`)).text();
      const metas = [...served.matchAll(/<meta name="theme-color" media="\(prefers-color-scheme: (light|dark)\)" content="(#[0-9A-F]{6})"/g)].map((m) => `${m[1]} ${m[2]}`);
      assert(metas.join(', ') === 'light #F3F5F9, dark #101622', `theme-color metas ${metas.join(', ')}`);
      return `served theme-color ${metas.join(', ')}`;
    });
    await check('icons: 192/512 any, 192/512 maskable, SVG, apple-touch-icon 180, all served with the right type and size', async () => {
      const purposes = manifest.icons.map((i) => `${i.sizes}:${i.purpose}`);
      for (const need of ['192x192:any', '512x512:any', '192x192:maskable', '512x512:maskable']) assert(purposes.includes(need), `missing ${need}`);
      for (const icon of [...manifest.icons.map((i) => ({ src: i.src, sizes: i.sizes, type: i.type })), { src: 'icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }]) {
        const res = await ctx.request.get(`${pwa.base}/${icon.src}`);
        assert(res.ok() && res.headers()['content-type'] === icon.type, `${icon.src} ${res.status()} ${res.headers()['content-type']}`);
        if (icon.type === 'image/png') {
          const { width, height } = pngSize(await res.body());
          assert(`${width}x${height}` === icon.sizes, `${icon.src} is ${width}x${height}`);
        }
      }
      const apple = await page.getAttribute('link[rel="apple-touch-icon"]', 'href');
      assert(apple === './icons/apple-touch-icon.png', 'apple-touch-icon link');
    });
    await check('iOS web-app tags present (capable, black-translucent status bar, title)', async () => {
      const get = (name: string) => page.getAttribute(`meta[name="${name}"]`, 'content');
      assert((await get('apple-mobile-web-app-capable')) === 'yes', 'capable');
      assert((await get('apple-mobile-web-app-status-bar-style')) === 'black-translucent', 'status bar');
      assert((await get('apple-mobile-web-app-title')) === 'SYNC LIFE', 'title');
    });

    console.log('\nService worker and offline');
    await check('service worker registers, activates and controls the page; hook reports offlineReady', async () => {
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 15_000 });
      const state = await page.evaluate(() => (window as unknown as { synclifePwa: { getState(): Record<string, unknown> } }).synclifePwa.getState());
      assert(state.serviceWorker === 'ready' && state.offlineReady === true && state.updateAvailable === false, JSON.stringify(state));
      const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
      return `scope ${scope}`;
    });
    await check("Chrome's installability checks pass (CDP Page.getInstallabilityErrors) and the manifest has no parse errors", async () => {
      const cdp = await ctx.newCDPSession(page);
      const { installabilityErrors } = (await cdp.send('Page.getInstallabilityErrors' as never)) as { installabilityErrors: { errorId: string }[] };
      const app = (await cdp.send('Page.getAppManifest' as never)) as { errors: unknown[]; url: string };
      const ids = installabilityErrors.map((e) => e.errorId).filter((id) => id !== 'in-incognito');
      assert(app.errors.length === 0, `manifest errors ${JSON.stringify(app.errors)}`);
      assert(ids.length === 0, `installability errors: ${ids.join(', ')}`);
      return installabilityErrors.length ? `ignored: ${installabilityErrors.map((e) => e.errorId).join(', ')} (Playwright contexts are incognito-like)` : 'no errors';
    });
    const cacheState = () =>
      page.evaluate(async () => {
        const names = await caches.keys();
        const entries: string[] = [];
        for (const name of names) for (const req of await (await caches.open(name)).keys()) entries.push(new URL(req.url).pathname);
        return { names, entries: entries.sort() };
      });
    await check('exactly one versioned shell cache holding exactly the precache list', async () => {
      const { names, entries } = await cacheState();
      assert(names.length === 1 && names[0] === `synclife-shell-${a.version}`, `caches ${names.join(', ')}`);
      const expected = a.precache.map((p) => (p.url === './' ? '/' : p.url.slice(1))).sort();
      assert(JSON.stringify(entries) === JSON.stringify(expected), `entries ${entries.join(' ')}`);
      return `${entries.length} entries`;
    });
    await check('API responses and images are never cached and are not served offline', async () => {
      const online = await page.evaluate(async () => {
        const api = await (await fetch('/api/probe')).json();
        const img = await fetch('/rota-probe.png');
        return { api, img: img.status };
      });
      assert(online.img === 200 && typeof (online.api as { hit?: number }).hit === 'number', 'online fetches work');
      const { entries } = await cacheState();
      assert(!entries.some((e) => e.includes('api') || e.includes('rota-probe')), `cached: ${entries.join(' ')}`);
      await ctx.setOffline(true);
      const offline = await page.evaluate(async () => {
        const out: string[] = [];
        for (const url of ['/api/probe', '/rota-probe.png']) {
          try {
            // no-store skips the browser's HTTP cache, so only a service-worker answer could succeed.
            await fetch(url, { cache: 'no-store' });
            out.push(`${url} served`);
          } catch {
            out.push(`${url} failed`);
          }
        }
        return out;
      });
      await ctx.setOffline(false);
      assert(offline.every((o) => o.endsWith('failed')), offline.join(', '));
      return offline.join(', ');
    });
    await check('the app reloads offline from the shell cache (navigation served by the worker)', async () => {
      await ctx.setOffline(true);
      const response = await page.reload();
      await page.waitForSelector('.app[aria-busy="false"], .welcome-title', { timeout: 15_000 });
      const fromSw = response?.fromServiceWorker() ?? false;
      const title = await page.title();
      await ctx.setOffline(false);
      assert(fromSw, 'navigation not served by the service worker');
      assert(title === 'SYNC LIFE', `title ${title}`);
      const hasWelcome = await page.locator('.welcome-title').count();
      return `served by worker, ${hasWelcome ? 'welcome' : 'app'} screen rendered`;
    });
    if (takeShots) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await mkdir(SHOTS, { recursive: true });
      await writeFile(path.join(SHOTS, 'pwa-offline-mobile-dark-390x844.png'), await screenshot(page));
    }
    await check('no console errors, warnings or CSP violations (meta + header policy)', async () => {
      const csp = await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
      assert(csp.length === 0, csp.join(' | '));
      assert(problems.length === 0, problems.join(' | '));
    });
    await check('no OCR file is requested while the app starts and runs (loaded only when a photo is read)', async () => {
      const ocr = startRequests.filter((u) => new URL(u).pathname.startsWith('/ocr/'));
      assert(ocr.length === 0, ocr.join(' '));
      assert(!a.precache.some((e) => e.url.startsWith('./ocr/')), 'OCR files in the precache list');
      return `${startRequests.length} requests, none under /ocr/`;
    });
    await check('secure storage (ADR-020): nothing is persisted at start-up; the app\u2019s own session key stays in memory (only "persist:" keys go to IndexedDB, encrypted)', async () => {
      const dbs = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
      assert(!dbs.includes('synclife-secure'), `databases: ${dbs.join(', ')}`);
      return `IndexedDB databases: ${dbs.length ? dbs.join(', ') : 'none'}`;
    });
    await check('injected inline script is blocked by the PWA policy', async () => {
      const probe = await page.evaluate(async () => {
        const s = document.createElement('script');
        s.textContent = 'window.__inlineRan = true';
        document.head.appendChild(s);
        await new Promise((r) => setTimeout(r, 50));
        return { ran: (window as unknown as { __inlineRan?: boolean }).__inlineRan === true, csp: (window as unknown as { __csp: string[] }).__csp };
      });
      assert(!probe.ran && probe.csp.some((v) => v.startsWith('script-src')), JSON.stringify(probe));
    });

    console.log('\nUpdate flow and install hook');
    await check('a new deployment is found, waits for consent, and applies with one reload', async () => {
      await page.evaluate(() => ((window as unknown as { __marker: number }).__marker = 42));
      await pwa.setRoot(b.outDir);
      await page.evaluate(() => (window as unknown as { synclifePwa: { checkForUpdate(): Promise<void> } }).synclifePwa.checkForUpdate());
      await page.waitForFunction(() => (window as unknown as { synclifePwa: { getState(): { updateAvailable: boolean } } }).synclifePwa.getState().updateAvailable, null, { timeout: 15_000 });
      await page.waitForTimeout(500);
      const stillSame = await page.evaluate(() => (window as unknown as { __marker?: number }).__marker === 42);
      assert(stillSame, 'page reloaded without consent');
      const before = await page.evaluate(() => (window as unknown as { synclifePwa: { shellVersion(): Promise<string | null> } }).synclifePwa.shellVersion());
      assert(before === a.version, `old shell ${before}`);
      await Promise.all([
        page.waitForEvent('load', { timeout: 15_000 }),
        page.evaluate(() => (window as unknown as { synclifePwa: { applyUpdate(): Promise<boolean> } }).synclifePwa.applyUpdate()),
      ]);
      await page.waitForSelector('.app[aria-busy="false"], .welcome-title', { timeout: 15_000 });
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
      const after = await page.evaluate(() => (window as unknown as { synclifePwa: { shellVersion(): Promise<string | null> } }).synclifePwa.shellVersion());
      const { names } = await cacheState();
      assert(after === b.version, `new shell ${after}`);
      assert(names.length === 1 && names[0] === `synclife-shell-${b.version}`, `caches ${names.join(', ')}`);
      return `${before} -> ${after}, old cache removed`;
    });
    await check('install hook: captures the prompt, suppresses the banner when the UI subscribes, prompts once', async () => {
      const out = await page.evaluate(async () => {
        const pwaApi = (window as unknown as { synclifePwa: { subscribe(l: (s: { installAvailable: boolean }) => void): () => void; promptInstall(): Promise<string>; getState(): { installAvailable: boolean }; apiVersion: number } }).synclifePwa;
        const seen: boolean[] = [];
        const unsubscribe = pwaApi.subscribe((s) => seen.push(s.installAvailable));
        let prompted = 0;
        const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> };
        event.prompt = async () => void prompted++;
        event.userChoice = Promise.resolve({ outcome: 'accepted' });
        window.dispatchEvent(event);
        const available = pwaApi.getState().installAvailable;
        const first = await pwaApi.promptInstall();
        const second = await pwaApi.promptInstall();
        unsubscribe();
        const frozen = Object.isFrozen(pwaApi);
        let replaced = false;
        try {
          (window as unknown as { synclifePwa: unknown }).synclifePwa = {};
          replaced = (window as unknown as { synclifePwa: { apiVersion?: number } }).synclifePwa.apiVersion !== 1;
        } catch {
          replaced = false;
        }
        return { available, defaultPrevented: event.defaultPrevented, first, second, prompted, seen, frozen, replaced };
      });
      assert(out.available && out.defaultPrevented && out.first === 'accepted' && out.second === 'unavailable' && out.prompted === 1, JSON.stringify(out));
      assert(out.frozen && !out.replaced, 'hook must be frozen and not replaceable');
      return `states ${out.seen.join(',')}`;
    });
    await check('theme-color follows the in-app Day/Night theme (data-theme on <html>)', async () => {
      const read = () => page.$$eval('meta[name="theme-color"]', (els) => els.map((e) => e.getAttribute('content')).join(','));
      await page.evaluate(() => (document.documentElement.dataset.theme = 'light'));
      await page.waitForTimeout(50);
      const day = await read();
      await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'));
      await page.waitForTimeout(50);
      const night = await read();
      assert(day === '#F3F5F9,#F3F5F9' && night === '#101622,#101622', `${day} / ${night}`);
      return `Day ${day.split(',')[0]}, Night ${night.split(',')[0]}`;
    });
    await ctx.close();
    await pwa.setRoot(a.outDir);

    console.log('\nOn-device OCR in the default build (ADR-014)');
    const synthetic = await renderSyntheticRota(browser);
    const foreign = await startForeignServer();
    const ocrName = `${OCR_CACHE_PREFIX}${a.ocr.version}`;
    const ocrWorkerUrl = `${pwa.base}/ocr/rota-ocr-worker.js`;
    const ocrCtx = await newContext(browser, { width: 1440, height: 900, scheme: 'dark' });
    const ocrPage = await ocrCtx.newPage();
    const ocrWatch = watchContext(ocrCtx, ocrPage, [/net::ERR_INTERNET_DISCONNECTED/]);
    await installOcrSpy(ocrPage);
    await go(ocrPage, `${pwa.base}/?frame=mac#/calendar/month`);
    const cacheMap = () =>
      ocrPage.evaluate(async () => {
        const out: Record<string, string[]> = {};
        for (const name of await caches.keys()) out[name] = (await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname).sort();
        return out;
      });
    try {
      await check("OCR build policy (meta, header and the OCR worker's own header): script-src 'self' 'wasm-unsafe-eval', worker-src 'self', no 'unsafe-eval'", async () => {
        const served = await ocrCtx.request.get(ocrWorkerUrl);
        const workerPolicy = served.headers()['content-security-policy'] ?? '';
        const problemsFound = [
          ...ocrPolicyProblems(a.cspMeta, true).map((x) => `meta: ${x}`),
          ...ocrPolicyProblems(a.cspHeader, true).map((x) => `header: ${x}`),
          ...ocrPolicyProblems(workerPolicy, true).map((x) => `worker: ${x}`),
        ];
        assert(problemsFound.length === 0, problemsFound.join('; '));
        assert((await ocrPage.getAttribute('meta[http-equiv="Content-Security-Policy"]', 'content')) === a.cspMeta, 'served meta policy differs from the build');
        assert((await ocrPage.getAttribute('meta[name="synclife-ocr"]', 'content')) === a.ocr!.meta, 'OCR meta tag');
        return a.cspMeta.match(/script-src [^;]+/)?.[0];
      });
      await check('the UI finds the shell engine ("Processing: On this device") and nothing under /ocr/ has loaded yet', async () => {
        await ocrPage.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 15_000 });
        await openRotaImport(ocrPage);
        const label = await processingLabel(ocrPage);
        assert(label === 'On this device', `Processing: ${label}`);
        const early = ocrWatch.requests.filter((u) => new URL(u).pathname.startsWith('/ocr/'));
        assert(early.length === 0, early.join(' '));
        return `Processing: "${label}"`;
      });
      const first = await readPhotoThroughUi(ocrPage, synthetic.png);
      await check(`REAL OCR: a synthetic rota photo chosen in Rota Import is prepared and read by the WebAssembly workers under the build's policy`, async () => {
        assert(first.ok && first.words, first.error ?? 'no result');
        const missing = missingWords(synthetic.words, first.words);
        assert(missing.length === 0, `not recognised: ${missing.join(' ')}`);
        // ISS-050: one instance of the pinned worker prepares the photo, one recognises it.
        const workers = await workerRecords(ocrPage);
        const problems = ocrWorkerProblems(workers, ocrWorkerUrl, 'wasm');
        assert(problems.length === 0, problems.join('; '));
        return `all ${synthetic.words.length} printed words recognised (${first.words.length} read) in ${first.ms} ms; workers: ${describeWorkers(workers)}`;
      });
      await check('the UI turns the recognised photo into shifts for review', async () => {
        assert(first.outcome === 'review', first.outcome);
        const summary = await reviewSummary(ocrPage);
        assert(summary === `We found ${synthetic.shifts} shifts`, `"${summary}"`);
        return summary;
      });
      if (takeShots) await writeFile(path.join(SHOTS, 'pwa-ocr-review-desktop-dark-1440x900.png'), await screenshot(ocrPage));
      await check('0 CSP violations, no console errors, and no request left the app origin (page, OCR worker, service worker)', async () => {
        const v = await cspViolations(ocrPage);
        assert(v.length === 0, v.join(' | '));
        assert(ocrWatch.problems.length === 0, ocrWatch.problems.join(' | '));
        const away = ocrWatch.requests.filter((u) => !isLocalRequest(u, pwa.base));
        assert(away.length === 0, away.join(' '));
        const files = [...new Set(ocrWatch.requests.map((u) => new URL(u).pathname).filter((p) => p.startsWith('/ocr/')))].sort();
        assert(files.length === a.ocr!.runtime.length, `OCR files requested: ${files.join(' ')}`);
        return `${ocrWatch.requests.length} requests, all to ${pwa.base}; OCR: ${files.join(', ')}`;
      });
      await check('after the first verified load the OCR files are kept in a separate versioned cache; the shell cache is unchanged', async () => {
        const state = await cacheMap();
        const expected = a.ocr!.runtime.map((e) => e.url.slice(1)).sort();
        assert(JSON.stringify(state[ocrName]) === JSON.stringify(expected), `${ocrName}: ${state[ocrName]?.join(' ') ?? 'missing'}`);
        const shell = `synclife-shell-${a.version}`;
        assert(Object.keys(state).sort().join(',') === [ocrName, shell].sort().join(','), `caches: ${Object.keys(state).join(', ')}`);
        assert(!state[shell]!.some((x) => x.startsWith('/ocr/')), 'OCR files in the shell cache');
        return `${ocrName}: ${expected.length} files`;
      });
      await check('a second photo on the same page reuses both workers (no new worker per photo)', async () => {
        // Leave the first review with the UI's own Discard, back to "Choose file".
        await ocrPage.getByRole('button', { name: 'Discard', exact: true }).click();
        await ocrPage.getByRole('button', { name: 'Choose file' }).waitFor({ timeout: 10_000 });
        const again = await readPhotoThroughUi(ocrPage, synthetic.png);
        assert(again.ok && again.words && missingWords(synthetic.words, again.words).length === 0, again.error ?? 'words missing');
        assert(again.outcome === 'review', again.outcome);
        const workers = await workerRecords(ocrPage);
        const problems = ocrWorkerProblems(workers, ocrWorkerUrl, 'wasm');
        assert(problems.length === 0, problems.join('; '));
        return `read again in ${again.ms} ms; workers: ${describeWorkers(workers)}`;
      });
      await check('offline: the app reloads and reads another photo from the verified OCR cache', async () => {
        await ocrCtx.setOffline(true);
        try {
          await reloadApp(ocrPage);
          await openRotaImport(ocrPage);
          const r = await readPhotoThroughUi(ocrPage, synthetic.png);
          assert(r.ok && r.words && missingWords(synthetic.words, r.words).length === 0, r.error ?? 'words missing');
          assert(r.outcome === 'review', r.outcome);
          const problems = ocrWorkerProblems(await workerRecords(ocrPage), ocrWorkerUrl, 'wasm');
          assert(problems.length === 0, problems.join('; '));
          return `read offline in ${r.ms} ms`;
        } finally {
          await ocrCtx.setOffline(false);
        }
      });
      await check('a tampered OCR file in the cache is never used: offline the read fails safely; online a verified copy replaces it', async () => {
        const wasmPath = a.ocr!.runtime.find((e) => e.url.endsWith('.wasm'))!.url.slice(1);
        const wasmIntegrity = a.ocr!.runtime.find((e) => e.url.endsWith('.wasm'))!.integrity;
        await ocrPage.evaluate(
          async ([name, p]) => {
            const cache = await caches.open(name);
            const bytes = new Uint8Array(await (await cache.match(p))!.arrayBuffer());
            bytes[1000] = bytes[1000]! ^ 0xff;
            await cache.put(p, new Response(bytes, { headers: { 'content-type': 'application/wasm' } }));
          },
          [ocrName, wasmPath] as const,
        );
        await ocrCtx.setOffline(true);
        let offline: UiRead | undefined;
        try {
          await reloadApp(ocrPage);
          await openRotaImport(ocrPage);
          offline = await readPhotoThroughUi(ocrPage, synthetic.png, 30_000);
        } finally {
          await ocrCtx.setOffline(false);
        }
        assert(offline && !offline.ok && offline.outcome !== 'review', `tampered copy was used (${offline?.outcome})`);
        const evicted = await ocrPage.evaluate(async ([name, p]) => (await (await caches.open(name)).match(p)) === undefined, [ocrName, wasmPath] as const);
        assert(evicted, 'tampered entry still cached');
        await reloadApp(ocrPage);
        await openRotaImport(ocrPage);
        const online = await readPhotoThroughUi(ocrPage, synthetic.png);
        assert(online.ok && online.outcome === 'review', `online: ${online.error ?? online.outcome}`);
        const restored = await ocrPage.evaluate(
          async ([name, p]) => {
            const bytes = await (await (await caches.open(name)).match(p))!.arrayBuffer();
            const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
            return `sha256-${btoa(String.fromCharCode(...d))}`;
          },
          [ocrName, wasmPath] as const,
        );
        assert(restored === wasmIntegrity, 'cached copy not the verified file');
        return `offline: "${offline.outcome}"; online: re-downloaded, verified, read`;
      });
      await check("the page policy still blocks eval and new Function (same-origin probe script); WebAssembly compiles", async () => {
        const probe = await runProbe(ocrPage);
        assert(probe.eval === 'EvalError' && probe.fn === 'EvalError' && probe.wasm === 'compiled', JSON.stringify(probe));
        const v = await cspViolations(ocrPage);
        assert(v.some((x) => x.startsWith('script-src') && x.endsWith('eval')), v.join(' | '));
        return JSON.stringify(probe);
      });
      await check('code from elsewhere is refused (blob: worker, foreign worker, foreign core script, importScripts in the OCR worker); the foreign server is never contacted', async () => {
        const r = await crossOriginAttempts(ocrPage, foreign.base, ocrWorkerUrl);
        assert(Object.values(r).every((x) => x.startsWith('refused')), JSON.stringify(r));
        assert(foreign.hits() === 0, `foreign server contacted ${foreign.hits()} times`);
        const v = await cspViolations(ocrPage);
        assert(v.some((x) => x.startsWith('worker-src') && x.includes('blob')), `no worker-src violation: ${v.join(' | ')}`);
        return Object.entries(r)
          .map(([k, x]) => `${k}: ${x}`)
          .join('; ');
      });
    } finally {
      await ocrCtx.close();
    }

    await check('meta-only hosting (no response headers, as on GitHub Pages): the photo is still read with 0 violations', async () => {
      const bare = await serve(a.outDir, { useHeadersFile: false });
      servers.push(bare);
      const c = await newContext(browser, { width: 1440, height: 900, scheme: 'dark' });
      const p = await c.newPage();
      const w = watchContext(c, p);
      await installOcrSpy(p);
      try {
        await go(p, `${bare.base}/?frame=mac#/calendar/month`);
        await openRotaImport(p);
        const r = await readPhotoThroughUi(p, synthetic.png);
        assert(r.ok && r.words && missingWords(synthetic.words, r.words).length === 0, r.error ?? 'words missing');
        const v = await cspViolations(p);
        assert(v.length === 0 && w.problems.length === 0, [...v, ...w.problems].join(' | '));
        assert(w.requests.every((u) => isLocalRequest(u, bare.base)), 'request left the origin');
        return `read in ${r.ms} ms under the meta policy only`;
      } finally {
        await c.close();
      }
    });
    foreign.close();

    console.log('\nBundled fonts (self-hosted, SIL OFL)');
    {
      // The real bundle plus a font shipped the way Stream A's bundle will ship Inter
      // (fonts/ + licence + @font-face); the bundle's own families are checked on the same page.
      const uiDist = path.join(UI_ROOT, 'dist');
      const realFonts = (await listUiBundleFiles(uiDist)).filter(isFontFile);
      const realFamilies = declaredFontFamilies(await readFile(path.join(uiDist, 'app.css'), 'utf8'));
      const fontUi = await makeUiBundleWithFont(uiDist, path.join(tmp, 'ui-font'));
      const fontBuild = await buildPwa({ uiDist: fontUi.uiDist, outDir: path.join(tmp, 'font'), ocr: false, quiet: true });
      const fontServer = await serve(fontBuild.outDir, { useHeadersFile: true });
      servers.push(fontServer);
      const foreignFonts = await startForeignServer();
      const c = await newContext(browser, { width: 1440, height: 900, scheme: 'dark' });
      const p = await c.newPage();
      const w = watchContext(c, p);
      await installOcrSpy(p);
      const families = [...realFamilies, FIXTURE_FONT_FAMILY];
      const files = [...realFonts, fontUi.fontFile];
      try {
        await go(p, `${fontServer.base}/?frame=mac#/calendar/month`);
        await check(`fonts ship with their licence, are precached, and load from the app origin under font-src; a font from elsewhere is refused (bundle's own: ${realFonts.length} files, families ${realFamilies.join(', ') || 'none yet'})`, async () => {
          const precached = fontBuild.precache.map((e) => e.url);
          for (const f of [...files, fontUi.licenceFile]) {
            assert((await readFile(path.join(fontBuild.outDir, f))).length > 0, `${f} not in the build`);
            assert(precached.some((u) => u.endsWith(`/${f}`) || u === f || u === `./${f}`), `${f} not precached (${precached.join(' ')})`);
          }
          const r = await checkBundledFonts(p, families, foreignFonts.base);
          const problems = fontProblems(r, families, files, fontServer.base, fontRequests(w.requests, foreignFonts.base));
          assert(problems.length === 0, problems.join('; '));
          assert(foreignFonts.hits() === 0, 'the foreign font server was contacted');
          return `${fontRequests(w.requests, foreignFonts.base).map((u) => new URL(u).pathname).join(', ')} loaded; foreign font ${r.foreign}`;
        });
        await check('offline: the installed app still loads its fonts from the shell cache', async () => {
          await p.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 15_000 });
          await c.setOffline(true);
          try {
            await reloadApp(p);
            const r = await checkBundledFonts(p, families, foreignFonts.base);
            const missing = families.filter((f) => !r.loaded[f]);
            assert(missing.length === 0, `not loaded offline: ${missing.join(', ')}`);
            return `${families.join(', ')} loaded offline`;
          } finally {
            await c.setOffline(false);
          }
        });
      } finally {
        await c.close();
        foreignFonts.close();
      }
    }

    console.log('\nStrict build without OCR (--no-ocr)');
    const strict = await serve(strictBuild.outDir, { useHeadersFile: true });
    servers.push(strict);
    const sCtx = await newContext(browser, { width: 1440, height: 900, scheme: 'dark' });
    const sPage = await sCtx.newPage();
    const sWatch = watchContext(sCtx, sPage);
    await installOcrSpy(sPage);
    try {
      await go(sPage, `${strict.base}/?frame=mac#/calendar/month`);
      await check("strict policy (meta and header): script-src 'self' only; no OCR tag, no ocr/ folder", async () => {
        const problemsFound = [...ocrPolicyProblems(strictBuild.cspMeta, false), ...ocrPolicyProblems(strictBuild.cspHeader, false)];
        assert(problemsFound.length === 0, problemsFound.join('; '));
        assert((await sPage.locator('meta[name="synclife-ocr"]').count()) === 0, 'OCR meta tag present');
        const res = await sCtx.request.get(`${strict.base}/ocr/rota-ocr-worker.js`);
        assert(res.status() === 404, `ocr/ served (${res.status()})`);
        return strictBuild.cspMeta.match(/script-src [^;]+/)?.[0];
      });
      await check('without OCR the UI offers the sample only ("Processing: On this device (sample only)")', async () => {
        await openRotaImport(sPage);
        const label = await processingLabel(sPage);
        assert(label === 'On this device (sample only)', `Processing: ${label}`);
        return `Processing: "${label}"`;
      });
      await check('strict build: 0 violations and no console errors while running; every request on the app origin', async () => {
        const v = await cspViolations(sPage);
        assert(v.length === 0 && sWatch.problems.length === 0, [...v, ...sWatch.problems].join(' | '));
        assert(sWatch.requests.every((u) => isLocalRequest(u, strict.base)), 'request left the origin');
      });
      await check('strict build still blocks WebAssembly (and eval): compile refused with a script-src violation', async () => {
        const probe = await runProbe(sPage);
        const direct = await sPage.evaluate(async () => {
          try {
            await WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
            return 'compiled';
          } catch (e) {
            return (e as Error).name;
          }
        });
        assert(probe.wasm === 'CompileError' && direct === 'CompileError', `probe ${probe.wasm}, direct ${direct}`);
        assert(probe.eval === 'EvalError' && probe.fn === 'EvalError', JSON.stringify(probe));
        const v = await cspViolations(sPage);
        assert(v.some((x) => x.startsWith('script-src') && x.endsWith('wasm-eval')), v.join(' | '));
        return `${JSON.stringify(probe)}; violations: ${[...new Set(v)].join(', ')}`;
      });
    } finally {
      await sCtx.close();
    }

    console.log('\nAppearance (approved baseline and control)');
    const screens: { file: string; view: ViewSpec; query: string; prepare?: (p: Page) => Promise<void> }[] = [
      { file: 'tablet-light-01-month.png', view: { width: 1024, height: 768, scheme: 'light' }, query: '' },
      { file: 'desktop-dark-01-month.png', view: { width: 1440, height: 900, scheme: 'dark' }, query: '?frame=mac', prepare: (p) => p.mouse.move(0, 0) },
      { file: 'mobile-light-01-welcome.png', view: { width: 390, height: 844, scheme: 'light', mobile: true }, query: '' },
      {
        file: 'mobile-dark-02-month.png',
        view: { width: 390, height: 844, scheme: 'dark', mobile: true },
        query: '',
        prepare: async (p) => {
          await p.getByRole('button', { name: 'Get Started' }).click();
          await p.waitForSelector('.m-topbar-title');
        },
      },
    ];
    for (const screen of screens) {
      const render = async (base: string) => {
        const c = await newContext(browser, screen.view);
        const p = await c.newPage();
        const issues = watchProblems(p);
        await openApp(p, `${base}/${screen.query}#/calendar/month`);
        await screen.prepare?.(p);
        const png = await screenshot(p);
        await c.close();
        return { png, issues };
      };
      const pwaShot = await render(pwa.base);
      const controlShot = await render(control.base);
      const approved = await readFile(path.join(APPROVED, screen.file));
      const vsControl = await comparePngs(browser, pwaShot.png, controlShot.png);
      const vsApproved = await comparePngs(browser, pwaShot.png, approved, { channelThreshold: BASELINE_CHANNEL_THRESHOLD });
      await check(`${screen.file}: PWA matches the plain UI bundle and the approved screen (tolerance ${pct(MAX_MISMATCH)} of pixels)`, async () => {
        assert(pwaShot.issues.length === 0, pwaShot.issues.join(' | '));
        assert(vsControl.sizeMatch && vsControl.mismatch <= MAX_MISMATCH, `vs control ${pct(vsControl.mismatch)}`);
        assert(vsApproved.sizeMatch, `size differs from approved (${pngSize(pwaShot.png).width}x${pngSize(pwaShot.png).height})`);
        assert(vsApproved.mismatch <= MAX_MISMATCH, `vs approved ${pct(vsApproved.mismatch)} of ${vsApproved.pixels} px`);
        return `vs control ${px(vsControl)}, vs approved ${px(vsApproved)}`;
      });
    }

    // Rota Import: the one approved screen whose copy depends on OCR being available.
    const rotaShot = async (base: string) => {
      const c = await newContext(browser, { width: 1440, height: 900, scheme: 'dark' });
      const p = await c.newPage();
      const issues = watchProblems(p);
      await openApp(p, `${base}/?frame=mac#/calendar/month`);
      await p.mouse.move(0, 0);
      await openRotaImport(p);
      const png = await screenshot(p);
      const card = await p.locator('section.card', { has: p.locator('#dest-title') }).boundingBox();
      await c.close();
      return { png, card, issues };
    };
    const approvedRota = await readFile(path.join(APPROVED, 'desktop-dark-09-rota-upload.png'));
    const strictRota = await rotaShot(strict.base);
    const ocrRota = await rotaShot(pwa.base);
    if (takeShots) await writeFile(path.join(SHOTS, 'pwa-ocr-rota-upload-desktop-dark-1440x900.png'), ocrRota.png);
    await check(`desktop-dark-09-rota-upload.png: the strict build matches the approved screen (tolerance ${pct(MAX_MISMATCH)})`, async () => {
      const d = await comparePngs(browser, strictRota.png, approvedRota, { channelThreshold: BASELINE_CHANNEL_THRESHOLD });
      assert(strictRota.issues.length === 0, strictRota.issues.join(' | '));
      assert(d.sizeMatch && d.mismatch <= MAX_MISMATCH, `vs approved ${pct(d.mismatch)}`);
      return `vs approved ${px(d)}`;
    });
    await check('desktop-dark-09-rota-upload.png with OCR: differs only inside the Import details card (the UI’s existing copy for an available engine)', async () => {
      assert(ocrRota.issues.length === 0, ocrRota.issues.join(' | '));
      assert(ocrRota.card, 'card');
      const card = ocrRota.card!;
      const d = await comparePngs(browser, ocrRota.png, approvedRota, { channelThreshold: BASELINE_CHANNEL_THRESHOLD, region: card });
      assert(d.sizeMatch, 'size');
      assert(d.outside / d.pixels <= MAX_OUTSIDE_REGION, `${d.outside} px differ outside the card ${JSON.stringify(card)} (allowed ${pct(MAX_OUTSIDE_REGION)}); changed area ${JSON.stringify(d.box)}`);
      return `${px(d)} differ, ${d.outside} px outside the card at x ${Math.round(card.x)}-${Math.round(card.x + card.width)}, y ${Math.round(card.y)}-${Math.round(card.y + card.height)}${d.box ? ` (changed area x ${d.box.x0}-${d.box.x1}, y ${d.box.y0}-${d.box.y1})` : ''}`;
    });

    // The same screen rendered from the offline shell cache.
    await check('mobile-dark-02-month.png rendered OFFLINE from the shell cache matches the approved screen', async () => {
      const view: ViewSpec = { width: 390, height: 844, scheme: 'dark', mobile: true };
      const c = await newContext(browser, view);
      const p = await c.newPage();
      await openApp(p, `${pwa.base}/#/calendar/month`);
      await p.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 15_000 });
      await c.setOffline(true);
      const response = await p.reload();
      await p.waitForSelector('.welcome-title');
      await p.getByRole('button', { name: 'Get Started' }).click();
      await p.waitForSelector('.m-topbar-title');
      const png = await screenshot(p);
      await c.close();
      const diff = await comparePngs(browser, png, await readFile(path.join(APPROVED, 'mobile-dark-02-month.png')), { channelThreshold: BASELINE_CHANNEL_THRESHOLD });
      assert(response?.fromServiceWorker(), 'not served by the worker');
      assert(diff.sizeMatch && diff.mismatch <= MAX_MISMATCH, `vs approved ${pct(diff.mismatch)}`);
      return `vs approved ${px(diff)}`;
    });
  } finally {
    await browser.close();
    for (const s of servers) s.close();
    await rm(tmp, { recursive: true, force: true });
  }
  const report = { ranAt: new Date().toISOString(), passed: results.filter((r) => r.ok).length, failed: failures, results };
  await mkdir(path.join(WEB_ROOT, 'test-results'), { recursive: true });
  await writeFile(path.join(WEB_ROOT, 'test-results/verify-pwa.json'), JSON.stringify(report, null, 2));
  console.log(`\nverify-pwa: ${report.passed} passed, ${report.failed} failed`);
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
