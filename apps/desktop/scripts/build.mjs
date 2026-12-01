// Builds the Electron shell into apps/desktop/dist:
//   dist/main.cjs     main process (Node, CommonJS, electron external)
//   dist/preload.cjs  sandboxed preload (browser platform: Node built-ins fail the build)
//   dist/ui/          copy of the built UI (apps/ui/dist), served as app://synclife/
// Usage: node apps/desktop/scripts/build.mjs [--ui-dist <dir>]
// Run `npm run build` at the repository root first to produce apps/ui/dist.
import * as esbuild from 'esbuild';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outdir = path.join(root, 'dist');
const argIndex = process.argv.indexOf('--ui-dist');
const uiDist = path.resolve(argIndex > 0 ? process.argv[argIndex + 1] : path.join(root, '../ui/dist'));

/**
 * The UI injects its design tokens as an inline <style> (apps/ui/src/main.tsx).
 * Rather than allow 'unsafe-inline', hash that exact stylesheet: bundle the UI's
 * tokens module, run tokensToCss() and take its SHA-256 for the CSP style-src.
 * If the UI stops injecting tokens (contract proposal platform-002), this can go.
 */
async function computeUiStyleHashes() {
  const tokensModule = path.join(root, '../ui/src/theme/tokens.ts');
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'synclife-tokens-'));
  try {
    const outfile = path.join(tmp, 'tokens.mjs');
    await esbuild.build({ entryPoints: [tokensModule], bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent' });
    const { tokensToCss } = await import(pathToFileURL(outfile).href);
    if (typeof tokensToCss !== 'function') throw new Error('tokensToCss() not found in apps/ui/src/theme/tokens.ts');
    return [`sha256-${createHash('sha256').update(tokensToCss(), 'utf8').digest('base64')}`];
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

const common = {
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
  define: { 'process.env.NODE_ENV': '"production"' },
};

async function main() {
  try {
    if (!(await stat(path.join(uiDist, 'index.html'))).isFile()) throw new Error('not a file');
  } catch {
    throw new Error(`UI bundle not found at ${uiDist}. Run \`npm run build\` at the repository root first.`);
  }
  await rm(outdir, { recursive: true, force: true });
  await mkdir(outdir, { recursive: true });
  const styleHashes = await computeUiStyleHashes();
  await esbuild.build({
    ...common,
    entryPoints: { main: path.join(root, 'src/main.ts') },
    platform: 'node',
    target: 'node22',
    define: { ...common.define, __SYNCLIFE_UI_STYLE_HASHES__: JSON.stringify(styleHashes) },
  });
  await esbuild.build({
    ...common,
    entryPoints: { preload: path.join(root, 'src/preload.ts') },
    platform: 'browser',
    target: 'chrome130',
  });
  await cp(uiDist, path.join(outdir, 'ui'), {
    recursive: true,
    // Ship only the bundle: no source maps or dot-files.
    filter: (src) => !path.basename(src).startsWith('.') && !src.endsWith('.map'),
  });
  console.log(`desktop build: ${path.relative(process.cwd(), outdir)} (ui from ${path.relative(process.cwd(), uiDist)}; style hashes ${styleHashes.join(' ')})`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
