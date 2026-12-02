// Builds the Electron shell into apps/desktop/dist:
//   dist/main.cjs     main process (Node, CommonJS, electron external)
//   dist/preload.cjs  sandboxed preload (browser platform: Node built-ins fail the build)
//   dist/ui/          copy of the built UI (apps/ui/dist), served as app://synclife/
// Usage: node apps/desktop/scripts/build.mjs [--ui-dist <dir>]
// Run `npm run build` at the repository root first to produce apps/ui/dist.
import * as esbuild from 'esbuild';
import { cp, mkdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outdir = path.join(root, 'dist');
const argIndex = process.argv.indexOf('--ui-dist');
const uiDist = path.resolve(argIndex > 0 ? process.argv[argIndex + 1] : path.join(root, '../ui/dist'));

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
  assertNoInlineCode(await readFile(path.join(uiDist, 'index.html'), 'utf8'));
  await rm(outdir, { recursive: true, force: true });
  await mkdir(outdir, { recursive: true });
  await esbuild.build({
    ...common,
    entryPoints: { main: path.join(root, 'src/main.ts') },
    platform: 'node',
    target: 'node22',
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
  console.log(`desktop build: ${path.relative(process.cwd(), outdir)} (ui from ${path.relative(process.cwd(), uiDist)}; hash-free CSP)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
