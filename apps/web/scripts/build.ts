// Builds the installable web app (PWA) from the built UI:
//   node --import tsx apps/web/scripts/build.ts [--ui-dist <dir>] [--out <dir>] [--no-ocr] [--connect-src https://host]
// Input: apps/ui/dist (run `npm run build` first). Output: apps/web/dist with
//   index.html     the UI page plus CSP meta, manifest link, Day/Night theme-color,
//                  iOS web-app tags and pwa.js (deferred, before app.js)
//   app.js/app.css the UI bundle, byte-for-byte (appearance unchanged)
//   pwa.js         registration, update flow and install hook (window.synclifePwa)
//   sw.js          service worker with the versioned app-shell list and SRI hashes
//   manifest.webmanifest, icons/  (icons from apps/web/icons, see generate-icons.ts)
//   _headers       optional response headers for static hosts that support the format
//   ocr/           on-device rota OCR (default; ADR-014): bundled worker, vendored SIMD
//                  Tesseract core, .wasm and language data (SHA-256 verified), plus
//                  licence texts. Not precached: loaded on the first photo read, then kept
//                  in a separate verified cache. CSP gains 'wasm-unsafe-eval' only here.
//                  --no-ocr builds the strict variant: no ocr/, no meta tag, script-src 'self'.
// Nothing is uploaded or published: hosting the output is an owner decision.
import { listUiBundleFiles } from '../../../packages/platform/tooling/ui-bundle';
import * as esbuild from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOcrBundle, OCR_DIR, writeOcrBundle, type OcrBundle } from '../../../packages/platform/tooling/ocr-assets';
import { buildWebCsp } from '../src/csp';
import { transformIndexHtml } from '../src/html';
import { ICON_SPECS, pngSize, SVG_ICON_FILE } from '../src/icons';
import { APP_NAME, createWebManifest } from '../src/manifest';
import { validateOcrAssets, validatePrecache, type PrecacheEntry } from '../src/sw-logic';
import { loadUiThemeColors, UI_ROOT, WEB_ROOT } from '../src/ui-sources';

export interface BuildOptions {
  uiDist?: string;
  outDir?: string;
  /** Ship on-device OCR (default true). false: the strict build without WebAssembly. */
  ocr?: boolean;
  connectSrc?: string[];
  quiet?: boolean;
}

export interface BuildResult {
  outDir: string;
  version: string;
  precache: PrecacheEntry[];
  cspMeta: string;
  cspHeader: string;
  /** null in the strict build. */
  ocr: {
    /** Files the service worker may cache after a verified first load ("./ocr/<file>" + SRI). */
    runtime: PrecacheEntry[];
    version: string;
    meta: string;
    bundle: OcrBundle;
  } | null;
}

const UI_FILES = ['app.js', 'app.css'] as const;
const integrityOf = (bytes: Uint8Array) => `sha256-${createHash('sha256').update(bytes).digest('base64')}`;

async function bundle(entry: string, define: Record<string, string>): Promise<Uint8Array> {
  const out = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    format: 'iife',
    target: ['es2022', 'chrome111', 'safari16.4'],
    minify: true,
    legalComments: 'none',
    write: false,
    logLevel: 'silent',
    define,
  });
  const file = out.outputFiles[0];
  if (!file) throw new Error(`esbuild produced no output for ${entry}`);
  return file.contents;
}

function headersFile(cspHeader: string, ocr: boolean): string {
  return [
    '# Response headers for static hosts that read this format (for example Cloudflare Pages or Netlify).',
    '# Paths assume the app is served from the site root. Hosting needs owner approval (docs/platform/DISTRIBUTION.md).',
    '/*',
    `  Content-Security-Policy: ${cspHeader}`,
    '  X-Content-Type-Options: nosniff',
    '  X-Frame-Options: DENY',
    '  Referrer-Policy: no-referrer',
    '  Cross-Origin-Opener-Policy: same-origin',
    '  Cross-Origin-Resource-Policy: same-origin',
    '  Permissions-Policy: camera=(), microphone=(), geolocation=(), usb=(), serial=(), hid=(), payment=()',
    '/',
    '  Cache-Control: no-cache',
    '/index.html',
    '  Cache-Control: no-cache',
    '/sw.js',
    '  Cache-Control: no-cache',
    '/manifest.webmanifest',
    '  Content-Type: application/manifest+json',
    '  Cache-Control: no-cache',
    // OCR file names carry no version: always revalidate (the service worker keeps its own verified copy).
    ...(ocr ? [`/${OCR_DIR}/*`, '  Cache-Control: no-cache'] : []),
    '',
  ].join('\n');
}

export async function buildPwa(options: BuildOptions = {}): Promise<BuildResult> {
  const uiDist = path.resolve(options.uiDist ?? path.join(UI_ROOT, 'dist'));
  const outDir = path.resolve(options.outDir ?? path.join(WEB_ROOT, 'dist'));
  const log = options.quiet ? () => undefined : (msg: string) => console.log(msg);
  try {
    if (!(await stat(path.join(uiDist, 'index.html'))).isFile()) throw new Error('not a file');
  } catch {
    throw new Error(`UI bundle not found at ${uiDist}. Run \`npm run build\` at the repository root first.`);
  }
  const colors = await loadUiThemeColors();
  const withOcr = options.ocr ?? true;
  const ocrBundle = withOcr ? await buildOcrBundle() : null;
  const cspOptions = { ocr: withOcr, connectSrc: options.connectSrc ?? [] };
  const cspMeta = buildWebCsp(cspOptions, 'meta');
  const cspHeader = buildWebCsp(cspOptions, 'header');

  await rm(outDir, { recursive: true, force: true });
  await mkdir(path.join(outDir, 'icons'), { recursive: true });
  const files = new Map<string, Uint8Array>(); // relative path -> bytes, everything precached

  // 1. UI bundle, unchanged.
  // Top-level files, plus self-hosted fonts and their licence in fonts/ (all precached, so
  // the installed app shows its own typeface offline).
  const uiEntries = await listUiBundleFiles(uiDist);
  for (const name of UI_FILES) if (!uiEntries.includes(name)) throw new Error(`UI bundle is missing ${name}`);
  for (const name of uiEntries) files.set(name, new Uint8Array(await readFile(path.join(uiDist, name))));

  // 2. Entry page.
  const html = transformIndexHtml(await readFile(path.join(uiDist, 'index.html'), 'utf8'), {
    csp: cspMeta,
    colors,
    appName: APP_NAME,
    ...(ocrBundle ? { ocrMeta: ocrBundle.meta } : {}),
  });
  files.set('index.html', new TextEncoder().encode(html));

  // 3. Icons (committed, generated from the approved app icon) and manifest.
  const record = JSON.parse(await readFile(path.join(WEB_ROOT, 'icons/ICONS.json'), 'utf8')) as { background: string; files: Record<string, { sha256: string }> };
  if (record.background.toUpperCase() !== colors.dark) throw new Error('Icons were generated with a different Night canvas: run generate-icons.ts');
  for (const spec of ICON_SPECS) {
    const bytes = new Uint8Array(await readFile(path.join(WEB_ROOT, 'icons', spec.file)));
    const { width, height } = pngSize(bytes);
    if (width !== spec.size || height !== spec.size) throw new Error(`icons/${spec.file} is ${width}x${height}, expected ${spec.size}`);
    if (createHash('sha256').update(bytes).digest('hex') !== record.files[spec.file]?.sha256) throw new Error(`icons/${spec.file} does not match ICONS.json`);
    files.set(`icons/${spec.file}`, bytes);
  }
  files.set(`icons/${SVG_ICON_FILE}`, new Uint8Array(await readFile(path.join(WEB_ROOT, 'icons', SVG_ICON_FILE))));
  files.set('manifest.webmanifest', new TextEncoder().encode(`${JSON.stringify(createWebManifest(colors), null, 2)}\n`));

  // 4. Page-side hook.
  files.set('pwa.js', await bundle(path.join(WEB_ROOT, 'src/client-entry.ts'), { __PWA_THEME_COLORS__: JSON.stringify(colors) }));

  // 5. Precache list with SRI, and a version derived from it (any byte change -> new version -> update flow).
  const precache = validatePrecache(
    [...files.entries()]
      .map(([rel, bytes]) => ({ url: rel === 'index.html' ? './' : `./${rel}`, integrity: integrityOf(bytes) }))
      .sort((a, b) => a.url.localeCompare(b.url)),
  );
  // 6. OCR files: listed for the worker's verified runtime cache, never precached.
  const ocrRuntime = ocrBundle
    ? validateOcrAssets(ocrBundle.assets.filter((a) => a.runtime).map((a) => ({ url: `./${OCR_DIR}/${a.file}`, integrity: a.integrity })))
    : [];
  const ocrVersion = ocrBundle ? createHash('sha256').update(JSON.stringify(ocrRuntime)).digest('hex').slice(0, 16) : null;
  const version = createHash('sha256').update(JSON.stringify({ precache, ocr: ocrRuntime })).digest('hex').slice(0, 16);
  const sw = await bundle(path.join(WEB_ROOT, 'src/sw.ts'), {
    __SW_VERSION__: JSON.stringify(version),
    __SW_PRECACHE__: JSON.stringify(precache),
    __SW_OCR_ASSETS__: JSON.stringify(ocrRuntime),
    __SW_OCR_VERSION__: JSON.stringify(ocrVersion),
  });

  for (const [rel, bytes] of files) {
    await mkdir(path.dirname(path.join(outDir, rel)), { recursive: true });
    await writeFile(path.join(outDir, rel), bytes);
  }
  if (ocrBundle) await writeOcrBundle(outDir, ocrBundle);
  await writeFile(path.join(outDir, 'sw.js'), sw);
  await writeFile(path.join(outDir, '_headers'), headersFile(cspHeader, withOcr));
  log(
    `pwa build: ${path.relative(process.cwd(), outDir) || '.'} (shell ${version}, ${precache.length} precached files; ` +
      (ocrBundle ? `on-device OCR: ${ocrRuntime.length} files loaded on first use, 'wasm-unsafe-eval' on)` : 'strict build without OCR)'),
  );
  return {
    outDir,
    version,
    precache,
    cspMeta,
    cspHeader,
    ocr: ocrBundle && ocrVersion ? { runtime: ocrRuntime, version: ocrVersion, meta: ocrBundle.meta, bundle: ocrBundle } : null,
  };
}

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i > 0 ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const connect = argValue('--connect-src');
  if (process.argv.includes('--allow-wasm')) {
    console.error("--allow-wasm was removed: 'wasm-unsafe-eval' comes only with on-device OCR (the default build); use --no-ocr for the strict build.");
    process.exit(2);
  }
  buildPwa({
    ...(argValue('--ui-dist') ? { uiDist: argValue('--ui-dist') } : {}),
    ...(argValue('--out') ? { outDir: argValue('--out') } : {}),
    ocr: !process.argv.includes('--no-ocr'),
    connectSrc: connect ? connect.split(',') : [],
  }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}

