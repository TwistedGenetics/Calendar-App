// Builds the Electron shell into apps/desktop/dist:
//   dist/main.cjs     main process (Node, CommonJS, electron external)
//   dist/preload.cjs  sandboxed preload (browser platform: Node built-ins fail the build)
//   dist/ui/          copy of the built UI (apps/ui/dist), served as app://synclife/
//   dist/ui/ocr/      on-device rota OCR (default, ADR-014): bundled worker, vendored SIMD
//                     Tesseract core, .wasm and language data, SHA-256 verified, plus licence
//                     texts; index.html gets the synclife-ocr meta tag (app.js is unchanged)
//                     and main.cjs adds 'wasm-unsafe-eval' to the CSP. --no-ocr builds the
//                     strict variant: no ocr/, no tag, script-src 'self'.
// Usage: node apps/desktop/scripts/build.mjs [--ui-dist <dir>] [--out <dir>] [--no-ocr]
// Run `npm run build` at the repository root first to produce apps/ui/dist.
import * as esbuild from 'esbuild';
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OCR_TOOLING = path.resolve(root, '../../packages/platform/tooling/ocr-assets.ts');

/**
 * The desktop CSP is hash-free (`script-src 'self'; style-src 'self'`): the UI
 * ships its design tokens as static CSS (platform-002). Refuse a UI bundle whose
 * entry page carries inline code, which that policy would silently block.
 */
export function assertNoInlineCode(html) {
  const problems = [];
  if (/<style[\s>]/i.test(html)) problems.push('inline <style>');
  if (/\sstyle\s*=/i.test(html)) problems.push('style attribute');
  if (/\son[a-z]+\s*=/i.test(html)) problems.push('inline event handler');
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (!/\ssrc\s*=/i.test(m[1]) || m[2].trim() !== '') problems.push('inline <script>');
  }
  if (problems.length) throw new Error(`UI index.html has ${problems.join(', ')}; the desktop CSP allows neither (no hashes, no 'unsafe-inline').`);
}

/**
 * The main process and the preload never run OCR, but they import @synclife/platform,
 * whose index reaches @synclife/rota-import (for the renderer's engine). rota-import is
 * not marked side-effect free (its worker entry starts itself when loaded in a worker),
 * so esbuild would keep about 150 KB of it in the preload. Marking it side-effect free
 * here lets esbuild drop every part these two bundles do not use.
 */
const rotaImportSideEffectFree = {
  name: 'synclife-rota-import-side-effect-free',
  setup(build) {
    const dir = path.resolve(root, '../../packages/rota-import/src') + path.sep;
    build.onResolve({ filter: /.*/ }, async (args) => {
      if (args.pluginData?.synclifeInner) return undefined;
      if (args.path !== '@synclife/rota-import' && !args.importer.startsWith(dir)) return undefined;
      const r = await build.resolve(args.path, { kind: args.kind, importer: args.importer, resolveDir: args.resolveDir, pluginData: { synclifeInner: true } });
      if (r.errors.length) return { errors: r.errors };
      return r.path.startsWith(dir) ? { path: r.path, sideEffects: false } : undefined;
    });
  },
};

const common = (outdir, ocr) => ({
  bundle: true,
  format: 'cjs',
  external: ['electron'],
  tsconfig: path.join(root, 'tsconfig.json'),
  outdir,
  outExtension: { '.js': '.cjs' },
  sourcemap: false,
  minify: false,
  legalComments: 'none',
  logLevel: 'info',
  define: { 'process.env.NODE_ENV': '"production"', __SYNCLIFE_DESKTOP_OCR__: JSON.stringify(ocr) },
  plugins: [rotaImportSideEffectFree],
});

/**
 * Builds the shell. Returns { outDir, ocr } where ocr is null for the strict build,
 * else { meta, files } (the files written to dist/ui/ocr).
 */
export async function buildDesktop({ uiDist = path.join(root, '../ui/dist'), outDir = path.join(root, 'dist'), ocr = true, quiet = false } = {}) {
  uiDist = path.resolve(uiDist);
  outDir = path.resolve(outDir);
  try {
    if (!(await stat(path.join(uiDist, 'index.html'))).isFile()) throw new Error('not a file');
  } catch {
    throw new Error(`UI bundle not found at ${uiDist}. Run \`npm run build\` at the repository root first.`);
  }
  const html = await readFile(path.join(uiDist, 'index.html'), 'utf8');
  assertNoInlineCode(html);
  const tooling = ocr ? await tsImport(OCR_TOOLING, import.meta.url) : null;
  const bundle = tooling ? await tooling.buildOcrBundle() : null;
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const logLevel = quiet ? 'silent' : 'info';
  await esbuild.build({
    ...common(outDir, Boolean(bundle)),
    logLevel,
    entryPoints: { main: path.join(root, 'src/main.ts') },
    platform: 'node',
    target: 'node22',
  });
  await esbuild.build({
    ...common(outDir, Boolean(bundle)),
    logLevel,
    entryPoints: { preload: path.join(root, 'src/preload.ts') },
    platform: 'browser',
    target: 'chrome130',
  });
  const uiOut = path.join(outDir, 'ui');
  await cp(uiDist, uiOut, {
    recursive: true,
    // Ship only the bundle: no source maps, dot-files or a stray ocr/ folder from elsewhere.
    filter: (src) => !path.basename(src).startsWith('.') && !src.endsWith('.map') && path.relative(uiDist, src) !== 'ocr',
  });
  let files = [];
  if (bundle) {
    files = (await tooling.writeOcrBundle(uiOut, bundle)).map((f) => path.relative(uiOut, f));
    await writeFile(path.join(uiOut, 'index.html'), tooling.insertOcrMeta(html, bundle));
  }
  if (!quiet) {
    console.log(
      `desktop build: ${path.relative(process.cwd(), outDir) || '.'} (ui from ${path.relative(process.cwd(), uiDist)}; hash-free CSP; ` +
        (bundle ? `on-device OCR in ui/ocr, 'wasm-unsafe-eval' on)` : 'strict build without OCR)'),
    );
  }
  return { outDir, ocr: bundle ? { meta: bundle.meta, files } : null };
}

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i > 0 ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildDesktop({
    ...(argValue('--ui-dist') ? { uiDist: argValue('--ui-dist') } : {}),
    ...(argValue('--out') ? { outDir: argValue('--out') } : {}),
    ocr: !process.argv.includes('--no-ocr'),
  }).catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
