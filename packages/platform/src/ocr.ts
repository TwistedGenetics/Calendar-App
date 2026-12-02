// On-device rota OCR offered by the shell (ADR-014, ISS-028; native: ISS-029).
//
// The UI bundle (app.js) is byte-identical in every shell, so whether text
// recognition is available is decided at run time from what the shell put on
// the page, never by a build-time define in app.js:
//   - PWA and desktop builds that include OCR write
//       <meta name="synclife-ocr" content="version=1; path=./ocr/; builds=simd">
//     and serve the bundled worker, the vendored Tesseract core, its .wasm and the
//     language data from that folder on the app's own origin. Their CSP is then
//     `script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'`. Builds without OCR
//     have no tag, no folder and the strict `script-src 'self'`.
//   - The mobile shell installs a native engine (Apple Vision, ML Kit) on
//     `window.synclifeNativeOcr` before app.js runs (apps/mobile/src/native-ocr-entry.ts).
// Nothing is fetched until the first photo is read: the engine starts its worker
// and loads the files on first use. Every asset comes from the app's own origin;
// the engine refuses a .wasm or language file whose SHA-256 is not the pinned one,
// and the worker refuses a core script from anywhere else (rota-import).
import { createTesseractWorkerEngine, isLocalScriptUrl, vendoredCoreFiles, wasmSimdSupported, type WorkerLike } from '@synclife/rota-import';
import type { OcrEngine, PlatformServices } from '@synclife/contracts';
import type { DeviceKey } from './web-secure-storage';

export type { OcrEngine } from '@synclife/contracts';

/**
 * PlatformServices (v0.3: `ocrEngine`, `install`, `SecureStorage.protection` are in the
 * contract) plus what browsers add: the non-extractable device key (ADR-020; Stream C).
 */
export type ShellPlatformServices = PlatformServices & { readonly deviceKey?: DeviceKey };

export const OCR_META_NAME = 'synclife-ocr';
/** Folder, relative to the app page, that holds the OCR files. */
export const OCR_ASSET_PATH = './ocr/';
export const OCR_WORKER_FILE = 'rota-ocr-worker.js';
export const OCR_LANG_FILE = 'eng.traineddata';
/** Largest OCR asset accepted from the app origin (the language data is about 4 MB). */
export const MAX_OCR_ASSET_BYTES = 16 * 1024 * 1024;

/** `simd`: tesseract-core-simd-lstm (Chrome 91+, Safari 16.4+, Firefox 89+); `baseline`: the non-SIMD build. */
export type OcrCoreBuild = 'simd' | 'baseline';

export interface ShellOcrConfig {
  version: 1;
  /** Relative folder such as "./ocr/". */
  path: string;
  /** Core builds shipped, in order of preference. */
  builds: OcrCoreBuild[];
}

const PATH_PATTERN = /^\.\/[a-z0-9][a-z0-9-]{0,31}\/$/;
const BUILDS: readonly OcrCoreBuild[] = ['simd', 'baseline'];

/** The meta tag content a build writes (see parseOcrMeta). */
export function formatOcrMeta(config: Omit<ShellOcrConfig, 'version'>): string {
  const parsed = parseOcrMeta(`version=1; path=${config.path}; builds=${config.builds.join(',')}`);
  if (!parsed) throw new Error('Invalid OCR shell configuration');
  return `version=1; path=${parsed.path}; builds=${parsed.builds.join(',')}`;
}

/** Strict parser: unknown keys, versions, folders or builds disable OCR rather than guess. */
export function parseOcrMeta(content: string | null | undefined): ShellOcrConfig | null {
  if (typeof content !== 'string' || content.length > 200) return null;
  const fields = new Map<string, string>();
  for (const part of content.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) return null;
    const key = trimmed.slice(0, eq).trim();
    if (fields.has(key)) return null;
    fields.set(key, trimmed.slice(eq + 1).trim());
  }
  if ([...fields.keys()].some((k) => k !== 'version' && k !== 'path' && k !== 'builds')) return null;
  if (fields.get('version') !== '1') return null;
  const path = fields.get('path') ?? '';
  if (!PATH_PATTERN.test(path)) return null;
  const builds = (fields.get('builds') ?? '').split(',').map((b) => b.trim());
  if (builds.length === 0 || builds.length > BUILDS.length || new Set(builds).size !== builds.length) return null;
  if (!builds.every((b): b is OcrCoreBuild => (BUILDS as readonly string[]).includes(b))) return null;
  return { version: 1, path, builds };
}

/** Files a shell must serve for the given core builds (runtime files only; licences are extra). */
export function ocrRuntimeFiles(builds: readonly OcrCoreBuild[]): string[] {
  const files = [OCR_WORKER_FILE];
  for (const build of builds) {
    const core = vendoredCoreFiles(build === 'simd');
    files.push(core.script, core.wasm);
  }
  files.push(OCR_LANG_FILE);
  return files;
}

/** What the shell engine needs from the page. Injected in tests. */
export interface ShellOcrEnvironment {
  /** Content of <meta name="synclife-ocr">, or null when absent. */
  readMeta(): string | null;
  /** document.baseURI: the OCR folder is resolved against it. */
  baseUrl: string;
  /** location.href: every asset must be on this page's origin. */
  pageUrl: string;
  /** Workers, WebAssembly and fetch are all available. */
  capable: boolean;
  simdSupported(): boolean;
  createWorker(url: string): WorkerLike;
  fetchBytes(url: string): Promise<Uint8Array>;
}

/** Page schemes where a same-origin worker can load the engine (capacitor: is the iOS app origin). */
const SCHEMES_WITH_OCR = new Set(['https:', 'http:', 'app:', 'capacitor:']);

/** The real page environment, or null outside a browser document. */
export function browserOcrEnvironment(globalObject: object = globalThis): ShellOcrEnvironment | null {
  const g = globalObject as {
    document?: { baseURI?: string; querySelector?(selector: string): { getAttribute(name: string): string | null } | null };
    location?: { href?: string };
    Worker?: new (url: string, options?: { type?: string; name?: string; credentials?: string }) => WorkerLike;
    WebAssembly?: unknown;
    fetch?: (url: string, init?: Record<string, unknown>) => Promise<{ ok: boolean; arrayBuffer(): Promise<ArrayBuffer> }>;
  };
  const doc = g.document;
  const href = g.location?.href;
  if (!doc || typeof doc.querySelector !== 'function' || typeof doc.baseURI !== 'string' || typeof href !== 'string') return null;
  const WorkerCtor = g.Worker;
  const fetchFn = g.fetch;
  return {
    readMeta: () => doc.querySelector!(`meta[name="${OCR_META_NAME}"]`)?.getAttribute('content') ?? null,
    baseUrl: doc.baseURI,
    pageUrl: href,
    capable: typeof WorkerCtor === 'function' && typeof g.WebAssembly === 'object' && g.WebAssembly !== null && typeof fetchFn === 'function',
    simdSupported: () => wasmSimdSupported(),
    createWorker: (url) => new WorkerCtor!(url, { type: 'classic', name: 'synclife-rota-ocr', credentials: 'same-origin' }),
    fetchBytes: async (url) => {
      const response = await fetchFn!.call(globalObject, url, { credentials: 'same-origin', redirect: 'error', mode: 'same-origin' });
      if (!response.ok) throw new Error('OCR asset unavailable');
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength > MAX_OCR_ASSET_BYTES) throw new Error('OCR asset too large');
      return new Uint8Array(buffer);
    },
  };
}

/** Resolves an OCR file inside the configured folder; null unless it stays on the page's own origin. */
function assetUrl(folder: URL, file: string, pageUrl: string): string | null {
  const url = new URL(file, folder);
  if (!url.href.startsWith(folder.href) || url.search || url.hash) return null;
  return isLocalScriptUrl(url.href, pageUrl) ? url.href : null;
}

/**
 * The WebAssembly Tesseract engine (in a Web Worker) when the shell ships it, else null.
 * Constructing it costs nothing: the worker and the files load on the first photo.
 */
export function createShellOcrEngine(env: ShellOcrEnvironment | null = browserOcrEnvironment()): OcrEngine | null {
  if (!env) return null;
  const config = parseOcrMeta(env.readMeta());
  if (!config || !env.capable) return null;
  let page: URL;
  let folder: URL;
  try {
    page = new URL(env.pageUrl);
    folder = new URL(config.path, env.baseUrl);
  } catch {
    return null;
  }
  if (!SCHEMES_WITH_OCR.has(page.protocol) || !isLocalScriptUrl(folder.href, page.href)) return null;
  const simd = env.simdSupported();
  const build = config.builds.find((b) => b === 'baseline' || simd);
  if (!build) return null; // e.g. only the SIMD build shipped and this browser lacks WebAssembly SIMD
  const core = vendoredCoreFiles(build === 'simd');
  const worker = assetUrl(folder, OCR_WORKER_FILE, page.href);
  const script = assetUrl(folder, core.script, page.href);
  const wasm = assetUrl(folder, core.wasm, page.href);
  const lang = assetUrl(folder, OCR_LANG_FILE, page.href);
  if (!worker || !script || !wasm || !lang) return null;
  return createTesseractWorkerEngine({
    createWorker: () => env.createWorker(worker),
    coreScriptUrl: script,
    loadWasm: () => env.fetchBytes(wasm),
    loadLangData: () => env.fetchBytes(lang),
  });
}

// ------------------------------------------------------------------ native engines (mobile shell)

/** Global the mobile shell's entry script sets before app.js runs. */
export const NATIVE_OCR_GLOBAL = 'synclifeNativeOcr';

const isEngine = (x: unknown): x is OcrEngine =>
  typeof x === 'object' && x !== null && typeof (x as OcrEngine).name === 'string' && (x as OcrEngine).name.length <= 100 && typeof (x as OcrEngine).recognize === 'function';

/** The native engine installed by the mobile shell, if any. */
export function getNativeOcrEngine(globalObject: object = globalThis): OcrEngine | null {
  const candidate = (globalObject as Record<string, unknown>)[NATIVE_OCR_GLOBAL];
  return isEngine(candidate) ? candidate : null;
}

/**
 * Publishes a native engine for createDefaultPlatform: frozen, read-only and
 * installed at most once, so later scripts cannot replace it.
 */
export function installNativeOcrEngine(globalObject: object, engine: OcrEngine): boolean {
  if (!isEngine(engine) || Object.prototype.hasOwnProperty.call(globalObject, NATIVE_OCR_GLOBAL)) return false;
  // A frozen facade: the engine object itself stays private to the shell.
  const facade: OcrEngine = Object.freeze({
    name: engine.name,
    ...(engine.acceptsPixels !== undefined ? { acceptsPixels: engine.acceptsPixels } : {}),
    ...(engine.reportsConfidence !== undefined ? { reportsConfidence: engine.reportsConfidence } : {}),
    ...(engine.acceptsMimeTypes ? { acceptsMimeTypes: Object.freeze([...engine.acceptsMimeTypes]) } : {}),
    recognize: (image: Parameters<OcrEngine['recognize']>[0], options?: Parameters<OcrEngine['recognize']>[1]) => engine.recognize(image, options),
    ...(engine.dispose ? { dispose: () => engine.dispose!() } : {}),
  });
  Object.defineProperty(globalObject, NATIVE_OCR_GLOBAL, { value: facade, writable: false, configurable: false, enumerable: false });
  return true;
}

/** The engine for this runtime: the native one when the mobile shell installed it, else the shell's WebAssembly one. */
export function findShellOcrEngine(globalObject: object = globalThis): OcrEngine | null {
  return getNativeOcrEngine(globalObject) ?? createShellOcrEngine(browserOcrEnvironment(globalObject));
}
