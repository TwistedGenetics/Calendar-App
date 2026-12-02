// Builds the installable web app (PWA) from the built UI:
//   node --import tsx apps/web/scripts/build.ts [--ui-dist <dir>] [--out <dir>] [--allow-wasm] [--connect-src https://host]
// Input: apps/ui/dist (run `npm run build` first). Output: apps/web/dist with
//   index.html     the UI page plus CSP meta, manifest link, Day/Night theme-color,
//                  iOS web-app tags and pwa.js (deferred, before app.js)
//   app.js/app.css the UI bundle, byte-for-byte (appearance unchanged)
//   pwa.js         registration, update flow and install hook (window.synclifePwa)
//   sw.js          service worker with the versioned app-shell list and SRI hashes
//   manifest.webmanifest, icons/  (icons from apps/web/icons, see generate-icons.ts)
//   _headers       optional response headers for static hosts that support the format
// Nothing is uploaded or published: hosting the output is an owner decision.
import * as esbuild from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWebCsp } from '../src/csp';
import { transformIndexHtml } from '../src/html';
import { ICON_SPECS, pngSize, SVG_ICON_FILE } from '../src/icons';
import { APP_NAME, createWebManifest } from '../src/manifest';
import { validatePrecache, type PrecacheEntry } from '../src/sw-logic';
import { loadUiThemeColors, UI_ROOT, WEB_ROOT } from '../src/ui-sources';

export interface BuildOptions {
  uiDist?: string;
  outDir?: string;
  allowWasm?: boolean;
  connectSrc?: string[];
  quiet?: boolean;
}

export interface BuildResult {
  outDir: string;
  version: string;
  precache: PrecacheEntry[];
  cspMeta: string;
  cspHeader: string;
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

function headersFile(cspHeader: string): string {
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
  const cspOptions = { allowWasm: options.allowWasm ?? false, connectSrc: options.connectSrc ?? [] };
  const cspMeta = buildWebCsp(cspOptions, 'meta');
  const cspHeader = buildWebCsp(cspOptions, 'header');

  await rm(outDir, { recursive: true, force: true });
  await mkdir(path.join(outDir, 'icons'), { recursive: true });
  const files = new Map<string, Uint8Array>(); // relative path -> bytes, everything precached

  // 1. UI bundle, unchanged.
  const uiEntries = (await readdir(uiDist)).filter((f) => f !== 'index.html' && !f.startsWith('.') && !f.endsWith('.map'));
  for (const name of UI_FILES) if (!uiEntries.includes(name)) throw new Error(`UI bundle is missing ${name}`);
  for (const name of uiEntries) {
    const src = path.join(uiDist, name);
    if (!(await stat(src)).isFile()) throw new Error(`Unexpected directory in the UI bundle: ${name} (extend the PWA build first)`);
    files.set(name, new Uint8Array(await readFile(src)));
  }

  // 2. Entry page.
  const html = transformIndexHtml(await readFile(path.join(uiDist, 'index.html'), 'utf8'), { csp: cspMeta, colors, appName: APP_NAME });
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
  const version = createHash('sha256').update(JSON.stringify(precache)).digest('hex').slice(0, 16);
  const sw = await bundle(path.join(WEB_ROOT, 'src/sw.ts'), {
    __SW_VERSION__: JSON.stringify(version),
    __SW_PRECACHE__: JSON.stringify(precache),
  });

  for (const [rel, bytes] of files) await writeFile(path.join(outDir, rel), bytes);
  await writeFile(path.join(outDir, 'sw.js'), sw);
  await writeFile(path.join(outDir, '_headers'), headersFile(cspHeader));
  log(`pwa build: ${path.relative(process.cwd(), outDir) || '.'} (shell ${version}, ${precache.length} precached files${cspOptions.allowWasm ? ", 'wasm-unsafe-eval' on" : ''})`);
  return { outDir, version, precache, cspMeta, cspHeader };
}

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i > 0 ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const connect = argValue('--connect-src');
  buildPwa({
    ...(argValue('--ui-dist') ? { uiDist: argValue('--ui-dist') } : {}),
    ...(argValue('--out') ? { outDir: argValue('--out') } : {}),
    allowWasm: process.argv.includes('--allow-wasm'),
    connectSrc: connect ? connect.split(',') : [],
  }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}

