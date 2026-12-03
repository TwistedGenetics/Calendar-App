// Shared Chrome checks for on-device OCR inside a BUILT shell (ADR-014, ISS-028),
// used by apps/web/scripts/verify-pwa.ts and apps/desktop/scripts/verify-bundle.mjs.
// The shell is loaded from its build output under its real Content-Security-Policy;
// the UI's own Rota Import screen reads a SYNTHETIC rota image (rendered here from
// the UI's synthetic sample, never a real rota) through the real worker and
// WebAssembly. Test instrumentation only observes: it records worker results, CSP
// violations and requests; it never relaxes the policy.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Browser, BrowserContext, Page } from 'playwright';
import { sampleRota } from '../../../apps/ui/src/data/sampleRota';

export const SYNTHETIC_NOW = new Date('2026-12-01T10:30:00Z');
/** Path a verifier serves the CSP probe from (test-only; never part of a build). */
export const PROBE_PATH = '/__csp-probe.js';

// ------------------------------------------------------------------ policy parsing

export function parseCsp(policy: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const part of policy.split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) out.set(name.toLowerCase(), values);
  }
  return out;
}

/**
 * ADR-014 conditions on one delivered policy. OCR builds: script-src exactly
 * 'self' 'wasm-unsafe-eval'. Strict builds: exactly 'self'. Both: worker-src
 * exactly 'self', no 'unsafe-eval' or 'unsafe-inline' token, no wildcard or http(s)
 * source in script-src/worker-src, default-src 'none'. Returns problems (empty = ok).
 */
export function ocrPolicyProblems(policy: string, ocr: boolean, appOrigins: readonly string[] = []): string[] {
  const p = parseCsp(policy);
  const problems: string[] = [];
  const script = p.get('script-src') ?? [];
  // appOrigins: the shell's own origin spelled out next to 'self' (mobile: capacitor://localhost).
  const self = ["'self'", ...appOrigins];
  const expected = ocr ? [...self, "'wasm-unsafe-eval'"] : self;
  if (script.join(' ') !== expected.join(' ')) problems.push(`script-src is "${script.join(' ')}", expected "${expected.join(' ')}"`);
  const worker = p.get('worker-src') ?? [];
  if (worker.join(' ') !== self.join(' ')) problems.push(`worker-src is "${worker.join(' ')}", expected "${self.join(' ')}"`);
  if ((p.get('default-src') ?? []).join(' ') !== "'none'") problems.push('default-src is not none');
  for (const [name, values] of p) {
    if (values.includes("'unsafe-eval'")) problems.push(`${name} has 'unsafe-eval'`);
    if (values.includes("'unsafe-inline'")) problems.push(`${name} has 'unsafe-inline'`);
  }
  for (const name of ['script-src', 'worker-src', 'child-src']) {
    if ((p.get(name) ?? []).some((v) => !appOrigins.includes(v) && (v === '*' || /^([a-z][a-z0-9+.-]*:|data:|blob:)/.test(v)))) problems.push(`${name} allows a remote, data: or blob: source`);
  }
  return problems;
}

// ------------------------------------------------------------------ synthetic rota image

export interface SyntheticRota {
  png: Buffer;
  /** Every word printed on the image. */
  words: string[];
  /** Shifts the UI should find for the sample's person. */
  shifts: number;
}

/**
 * Renders the UI's own synthetic sample rota (first household member, "Jamie") as a
 * PNG, word by word at its layout position, in a separate page without any policy.
 */
export async function renderSyntheticRota(browser: Browser, scale = 3, who: { member: 'first' | 'second'; name: string } = { member: 'first', name: 'Jamie' }): Promise<SyntheticRota & { cells: string[][]; dates: string[]; title: string; personLabel: string }> {
  const sample = sampleRota(SYNTHETIC_NOW, who.member, who.name);
  const doc = sample.document;
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const spans = doc.words
    .map((w) => `<span style="position:absolute;left:${w.bbox.x0 * scale}px;top:${w.bbox.y0 * scale}px;font-size:${(w.bbox.y1 - w.bbox.y0) * scale}px;line-height:1">${esc(w.text)}</span>`)
    .join('');
  const page = await browser.newPage({ viewport: { width: doc.width * scale, height: doc.height * scale }, deviceScaleFactor: 1 });
  try {
    await page.setContent(`<!doctype html><html><body style="margin:0;background:#fff;color:#111;font-family:'DejaVu Sans Mono','Liberation Mono',monospace">${spans}</body></html>`);
    const png = await page.screenshot({ type: 'png' });
    return {
      png,
      words: doc.words.map((w) => w.text),
      shifts: sample.cells.length,
      cells: sample.cells.map((c) => c.lines),
      dates: sample.dates,
      title: sample.title,
      personLabel: sample.personLabel,
    };
  } finally {
    await page.close();
  }
}

// ------------------------------------------------------------------ instrumentation

export interface Watch {
  /** Every request the context made (page, workers, service worker). */
  requests: string[];
  /** Console errors/warnings and page errors. */
  problems: string[];
}

/** Records requests and problems for a context; call before the first navigation. */
export function watchContext(context: BrowserContext, page: Page, ignore: RegExp[] = []): Watch {
  const watch: Watch = { requests: [], problems: [] };
  context.on('request', (r) => watch.requests.push(r.url()));
  page.on('console', (m) => {
    if (ignore.some((re) => re.test(m.text()))) return;
    if (m.type() === 'error' || m.type() === 'warning' || /Content Security Policy/i.test(m.text())) watch.problems.push(`console ${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => watch.problems.push(`pageerror: ${e.message}`));
  return watch;
}

/**
 * Before any page script: records CSP violations (window.__csp), worker script URLs
 * (window.__workers) and OCR results the worker posts back (window.__ocr).
 */
export async function installOcrSpy(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[]; __workers: string[]; __ocr: unknown[] };
    w.__csp = [];
    w.__workers = [];
    w.__ocr = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
    const NativeWorker = window.Worker;
    const add = NativeWorker.prototype.addEventListener;
    NativeWorker.prototype.addEventListener = function (this: Worker, type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
      if (type !== 'message' || typeof listener !== 'function') return add.call(this, type, listener, options);
      return add.call(
        this,
        type,
        (e: Event) => {
          const data = (e as MessageEvent).data as { type?: string; result?: unknown } | null;
          if (data?.type === 'result') w.__ocr.push(data.result);
          return listener.call(this, e);
        },
        options,
      );
    } as typeof NativeWorker.prototype.addEventListener;
    // Per worker: its URL, the message types the page sent it (its role: 'prepare' for photo
    // preparation, 'init'/'recognize' for OCR) and whether the page terminated it.
    const info: { url: string; sent: string[]; terminated: boolean }[] = [];
    (w as unknown as { __workerInfo: typeof info }).__workerInfo = info;
    // Plain code only (no private fields or helpers): this function is serialised into the page.
    const entries = new WeakMap<Worker, { url: string; sent: string[]; terminated: boolean }>();
    const post = NativeWorker.prototype.postMessage;
    const end = NativeWorker.prototype.terminate;
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        const href = String(new URL(String(url), document.baseURI));
        w.__workers.push(href);
        const entry = { url: href, sent: [] as string[], terminated: false };
        entries.set(this, entry);
        info.push(entry);
      }
    };
    NativeWorker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: unknown[]) {
      const entry = entries.get(this);
      const type = (message as { type?: unknown } | null)?.type;
      if (entry && typeof type === 'string' && !entry.sent.includes(type)) entry.sent.push(type);
      return (post as (...a: unknown[]) => void).call(this, message, ...rest);
    } as typeof NativeWorker.prototype.postMessage;
    NativeWorker.prototype.terminate = function (this: Worker) {
      const entry = entries.get(this);
      if (entry) entry.terminated = true;
      return end.call(this);
    };
  });
}

export interface WorkerRecord {
  url: string;
  /** Message types the page sent this worker, in first-use order. */
  sent: string[];
  terminated: boolean;
}

export const workerRecords = (page: Page) => page.evaluate(() => (window as unknown as { __workerInfo: WorkerRecord[] }).__workerInfo);

/**
 * The OCR workers a shell must have started after reading photos through the UI (ISS-050
 * design: rota-import's createBrowserImagePreparer runs a second instance of the same
 * rota-ocr-worker.js to prepare photos; both instances live on for the next photo and are
 * terminated only on cancel, time-out or failure).
 *   engine 'wasm':   exactly two, both the pinned worker URL: one only ever sent 'prepare',
 *                    one sent 'init' and 'recognize' and never 'prepare'.
 *   engine 'native': exactly one, the pinned URL, only ever sent 'prepare' (recognition is
 *                    native; the WebAssembly engine never starts).
 * Reading more photos on the same page must not start more workers, and none may be
 * terminated after successful reads. Returns problems (empty = ok).
 */
export function ocrWorkerProblems(records: readonly WorkerRecord[], workerUrl: string, engine: 'wasm' | 'native'): string[] {
  const problems: string[] = [];
  const expected = engine === 'wasm' ? 2 : 1;
  if (records.length !== expected) problems.push(`${records.length} workers started, expected ${expected} (${records.map((r) => `${r.url} [${r.sent.join(',')}]`).join(' ')})`);
  for (const r of records) {
    if (r.url !== workerUrl) problems.push(`worker from ${r.url}, expected only ${workerUrl}`);
    if (r.terminated) problems.push(`a worker [${r.sent.join(',')}] was terminated after a successful read`);
  }
  const preparers = records.filter((r) => r.sent.length > 0 && r.sent.every((t) => t === 'prepare'));
  const recognisers = records.filter((r) => r.sent.includes('init') && r.sent.includes('recognize') && !r.sent.includes('prepare'));
  if (preparers.length !== 1) problems.push(`${preparers.length} preparation workers, expected 1`);
  if (recognisers.length !== (engine === 'wasm' ? 1 : 0)) problems.push(`${recognisers.length} WebAssembly recognition workers, expected ${engine === 'wasm' ? 1 : 0}`);
  const unexplained = records.filter((r) => !preparers.includes(r) && !recognisers.includes(r));
  if (unexplained.length) problems.push(`workers with an unexpected role: ${unexplained.map((r) => `[${r.sent.join(',')}]`).join(' ')}`);
  return problems;
}

/** One-line description of the workers for a check's detail. */
export const describeWorkers = (records: readonly WorkerRecord[]) =>
  records.map((r) => `${new URL(r.url).pathname} [${r.sent.join(',') || 'no messages'}]${r.terminated ? ' terminated' : ' alive'}`).join('; ');

export const cspViolations = (page: Page) => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
export const workerUrls = (page: Page) => page.evaluate(() => (window as unknown as { __workers: string[] }).__workers);

/** Text of the Rota Import "Processing" entry ("On this device" or "On this device (sample only)"). */
export async function processingLabel(page: Page): Promise<string> {
  const dl = page.locator('dl.kv').first();
  await dl.waitFor({ timeout: 10_000 });
  return dl.evaluate((el) => {
    const terms = [...el.querySelectorAll('dt')];
    const dt = terms.find((t) => t.textContent?.trim() === 'Processing');
    return dt?.nextElementSibling?.textContent?.trim() ?? '';
  });
}

export async function openRotaImport(page: Page): Promise<void> {
  await page.locator('.sidebar .nav-item', { hasText: 'Rota Import' }).click();
  await page.getByRole('button', { name: 'Choose file' }).waitFor({ timeout: 10_000 });
}

export interface UiRead {
  /** Words the worker returned for the photo (null when no result arrived). */
  words: string[] | null;
  ok: boolean;
  error?: string;
  ms: number;
  /** "review" when the UI opened the review, otherwise the message it showed. */
  outcome: string;
}

/** Reads a photo through the UI's own "Choose file" flow on the Rota Import screen. */
export async function readPhotoThroughUi(page: Page, png: Buffer, timeoutMs = 90_000): Promise<UiRead> {
  const before = await page.evaluate(() => (window as unknown as { __ocr: unknown[] }).__ocr.length);
  const started = Date.now();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Choose file' }).click()]);
  await chooser.setFiles({ name: 'synthetic-rota.png', mimeType: 'image/png', buffer: png });
  // Either the worker answers, or the UI reports a failure (for example when the engine cannot start).
  await page.waitForFunction(
    (n) => (window as unknown as { __ocr: unknown[] }).__ocr.length > n || !!document.querySelector('[role="alert"]') || /Review Shifts/.test(document.querySelector('main')?.textContent ?? ''),
    before,
    { timeout: timeoutMs },
  );
  const ms = Date.now() - started;
  const result = await page.evaluate((n) => (window as unknown as { __ocr: unknown[] }).__ocr[n] ?? null, before);
  // The UI shows its processing steps for a moment before the review or a message.
  await page.waitForFunction(() => /Review Shifts/.test(document.querySelector('main')?.textContent ?? '') || !!document.querySelector('[role="alert"]'), null, { timeout: 30_000 });
  const review = /Review Shifts/.test((await page.locator('main').textContent()) ?? '');
  const outcome = review ? 'review' : ((await page.getByRole('alert').first().textContent()) ?? '').trim();
  const r = result as { ok: boolean; value?: { words: { text: string }[] }; error?: { message: string } } | null;
  if (!r) return { words: null, ok: false, error: 'no OCR result from the worker', ms, outcome };
  return r.ok ? { words: r.value!.words.map((w) => w.text), ok: true, ms, outcome } : { words: null, ok: false, error: r.error?.message ?? 'error', ms, outcome };
}

/** The synthetic sample's words with boxes as fractions of the page (for native-engine stubs). */
export function syntheticWordsNormalised(): { text: string; x0: number; y0: number; x1: number; y1: number }[] {
  const doc = sampleRota(SYNTHETIC_NOW, 'first', 'Jamie').document;
  return doc.words.map((w) => ({ text: w.text, x0: w.bbox.x0 / doc.width, y0: w.bbox.y0 / doc.height, x1: w.bbox.x1 / doc.width, y1: w.bbox.y1 / doc.height }));
}

/** Expected words that the OCR result is missing (exact tokens, case-sensitive). */
export function missingWords(expected: readonly string[], actual: readonly string[]): string[] {
  const have = new Set(actual);
  return expected.filter((w) => !have.has(w));
}

/** Text of the review heading's summary ("We found 5 shifts ..."). */
export async function reviewSummary(page: Page): Promise<string> {
  return ((await page.locator('main').textContent()) ?? '').match(/We found \d+ shifts?/)?.[0] ?? '';
}

// ------------------------------------------------------------------ probes

/**
 * Same-origin probe script (served by the verifier at PROBE_PATH and inserted with a
 * <script src>, which 'self' allows). Runs as page script, so unlike DevTools
 * evaluation it is fully subject to the document's CSP.
 */
export const PROBE_SCRIPT = `(() => {
  const out = {};
  try { out.eval = String(eval('1 + 1')); } catch (e) { out.eval = e.name; }
  try { out.fn = String(new Function('return 2')()); } catch (e) { out.fn = e.name; }
  window.__probe = out;
  WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]))
    .then(() => { out.wasm = 'compiled'; }, (e) => { out.wasm = e.name; })
    .finally(() => { out.done = true; });
})();`;

export interface ProbeResult {
  eval: string;
  fn: string;
  wasm: string;
}

export async function runProbe(page: Page): Promise<ProbeResult> {
  await page.evaluate((src) => {
    const s = document.createElement('script');
    s.src = src;
    document.head.appendChild(s);
  }, PROBE_PATH);
  await page.waitForFunction(() => (window as unknown as { __probe?: { done?: boolean } }).__probe?.done === true, null, { timeout: 10_000 });
  return page.evaluate(() => (window as unknown as { __probe: ProbeResult }).__probe);
}

/** A server on another origin (localhost vs 127.0.0.1, other port) that counts hits. */
export async function startForeignServer(): Promise<{ base: string; hits: () => number; close: () => void }> {
  let hits = 0;
  const server = http.createServer((_req, res) => {
    hits++;
    res.writeHead(200, { 'content-type': 'text/javascript', 'access-control-allow-origin': '*' }).end('self.__foreign = true; postMessage("foreign code ran");');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://localhost:${(server.address() as AddressInfo).port}`, hits: () => hits, close: () => server.close() };
}

export interface CrossOriginResult {
  /** blob: worker (CSP worker-src 'self'). */
  blobWorker: string;
  /** Worker script from another origin. */
  foreignWorker: string;
  /** The OCR worker asked to load its core from another origin. */
  foreignCore: string;
  /** importScripts() of another origin's script inside the OCR worker (its own CSP). */
  foreignImport: string;
}

/**
 * Tries to bring in executable code from elsewhere. Expected: every attempt refused
 * and the foreign server never contacted.
 */
export async function crossOriginAttempts(page: Page, foreignBase: string, ocrWorkerUrl: string): Promise<CrossOriginResult> {
  const workerPromise = page.waitForEvent('worker', { predicate: (w) => w.url() === ocrWorkerUrl, timeout: 10_000 });
  const inPage = await page.evaluate(
    async ([foreign, ocrWorker]) => {
      const out: Record<string, string> = {};
      out.blobWorker = await new Promise<string>((resolve) => {
        try {
          const w = new Worker(URL.createObjectURL(new Blob(['postMessage("blob worker ran")'], { type: 'text/javascript' })));
          w.onmessage = () => resolve('ran');
          w.onerror = () => resolve('refused');
          setTimeout(() => resolve('refused (no start)'), 2000);
        } catch (e) {
          resolve(`refused (${(e as Error).name})`);
        }
      });
      try {
        new Worker(`${foreign}/evil-worker.js`);
        out.foreignWorker = 'created';
      } catch (e) {
        out.foreignWorker = `refused (${(e as Error).name})`;
      }
      out.foreignCore = await new Promise<string>((resolve) => {
        const w = new Worker(ocrWorker);
        (window as unknown as { __probeWorker: Worker }).__probeWorker = w;
        w.onmessage = (e) => {
          const d = e.data as { type: string; error?: { message: string } };
          resolve(d.type === 'init-error' ? `refused (${d.error?.message})` : `accepted (${d.type})`);
        };
        w.postMessage({ type: 'init', coreScriptUrl: `${foreign}/tesseract-core.js`, wasm: new ArrayBuffer(8), langData: new ArrayBuffer(8), lang: 'eng' });
      });
      return out;
    },
    [foreignBase, ocrWorkerUrl] as const,
  );
  const worker = await workerPromise;
  // DevTools evaluation skips eval checks but not fetch checks: importScripts is still governed by the worker's CSP.
  const foreignImport = await worker.evaluate(async (url) => {
    try {
      (self as unknown as { importScripts(u: string): void }).importScripts(url);
      return 'loaded';
    } catch (e) {
      return `refused (${(e as Error).name})`;
    }
  }, `${foreignBase}/evil-import.js`);
  await page.evaluate(() => (window as unknown as { __probeWorker: Worker }).__probeWorker.terminate());
  return { ...(inPage as Omit<CrossOriginResult, 'foreignImport'>), foreignImport };
}

/** True when a URL is on the app origin (or an in-page data:/blob: resource). */
export function isLocalRequest(url: string, appOrigin: string): boolean {
  if (url.startsWith('data:') || url.startsWith('blob:')) return true;
  try {
    return new URL(url).origin === appOrigin;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ bundled fonts

export interface FontCheck {
  /** Families asked for, and whether the browser loaded a face for each. */
  loaded: Record<string, boolean>;
  /** Outcome of loading a font from another origin: "refused (font-src)" expected. */
  foreign: string;
}

/**
 * Asks the page to load each family the bundle declares, lists the font files it fetched,
 * and tries a font from another origin (must be refused by font-src before any request).
 */
export async function checkBundledFonts(page: Page, families: readonly string[], foreignBase: string): Promise<FontCheck> {
  return page.evaluate(
    async ([names, foreign]) => {
      const loaded: Record<string, boolean> = {};
      for (const name of names) {
        try {
          const faces = await document.fonts.load(`16px "${name}"`);
          loaded[name] = faces.some((f) => f.status === 'loaded');
        } catch {
          loaded[name] = false;
        }
      }
      const before = (window as unknown as { __csp: string[] }).__csp.length;
      let outcome = 'LOADED';
      try {
        const face = new FontFace('SyncLifeForeignFont', `url(${foreign}/font.woff2)`);
        await face.load();
      } catch {
        outcome = 'refused';
      }
      await new Promise((r) => setTimeout(r, 50));
      const violation = (window as unknown as { __csp: string[] }).__csp.slice(before).some((v) => v.startsWith('font-src'));
      return { loaded, foreign: outcome === 'refused' && violation ? 'refused (font-src)' : outcome };
    },
    [families, foreignBase] as const,
  );
}

/** Font file URLs among the requests a context made (watchContext(...).requests), without the deliberate probe. */
/** `probeBase`: the other-origin server of checkBundledFonts, whose refused attempt is also logged. */
export const fontRequests = (requests: readonly string[], probeBase: string) => requests.filter((u) => /\.(woff2?|ttf|otf)(\?|$)/i.test(u) && !u.startsWith(`${probeBase}/`));

/**
 * Problems with a FontCheck for a bundle that ships `fontFiles` and declares `families`
 * (empty = ok). `requested` is every font URL the browser asked for (fontRequests).
 */
export function fontProblems(result: FontCheck, families: readonly string[], fontFiles: readonly string[], appOrigin: string, requested: readonly string[]): string[] {
  const problems: string[] = [];
  if (fontFiles.length > 0 && families.length === 0) problems.push('font files ship but app.css declares no @font-face for them');
  for (const f of families) if (!result.loaded[f]) problems.push(`"${f}" did not load from the app`);
  for (const url of requested) {
    if (new URL(url).origin !== appOrigin) problems.push(`font fetched from ${url}`);
  }
  if (families.length > 0 && requested.length === 0) problems.push('no font file was requested');
  if (result.foreign !== 'refused (font-src)') problems.push(`a font from another origin was not refused by font-src (${result.foreign})`);
  return problems;
}
