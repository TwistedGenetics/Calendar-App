// Production build for the Phase 1 prototype.
//   node scripts/build.mjs           -> dist/ (index.html + app.js + app.css)
//   node scripts/build.mjs --single  -> dist-single/index.html (one self-contained file)
// The output is a static bundle that Electron (macOS) and Capacitor (iOS/Android)
// can load later; it uses a classic IIFE script so it also opens from file://.
import * as esbuild from 'esbuild';
import { mkdir, readFile, readdir, writeFile, copyFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const single = process.argv.includes('--single');
const tokensModule = path.join(root, 'src/theme/tokens.ts');

/**
 * Design tokens as a STATIC stylesheet (contract proposal platform-002): main.tsx
 * imports "synclife:tokens.css", which this plugin answers with tokensToCss() from
 * src/theme/tokens.ts, so the tokens end up in app.css. Nothing is injected at
 * run time, so a strict `style-src 'self'` Content-Security-Policy needs no hash.
 */
export const tokensPlugin = {
  name: 'synclife-tokens',
  setup(build) {
    build.onResolve({ filter: /^synclife:tokens\.css$/ }, () => ({ path: 'tokens.css', namespace: 'synclife-tokens' }));
    build.onLoad({ filter: /.*/, namespace: 'synclife-tokens' }, async () => {
      const out = await esbuild.build({ entryPoints: [tokensModule], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' });
      const source = out.outputFiles[0].text;
      const { tokensToCss } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
      if (typeof tokensToCss !== 'function') throw new Error('tokensToCss() not found in src/theme/tokens.ts');
      return { contents: tokensToCss(), loader: 'css', resolveDir: path.dirname(tokensModule), watchFiles: [tokensModule] };
    });
  },
};

export const buildOptions = (overrides = {}) => ({
  entryPoints: [path.join(root, 'src/main.tsx')],
  bundle: true,
  format: 'iife',
  target: ['es2022', 'chrome111', 'safari16.4'],
  jsx: 'automatic',
  sourcemap: false,
  minify: true,
  legalComments: 'none',
  outdir: path.join(root, 'dist'),
  entryNames: 'app',
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'info',
  plugins: [tokensPlugin],
  // The bundled Inter faces (apps/ui/fonts) are copied to dist/fonts/ under their own names, with
  // fonts/OFL.txt beside them: the layout the shells accept (packages/platform/tooling/ui-bundle.ts).
  loader: { '.otf': 'file' },
  assetNames: 'fonts/[name]',
  ...overrides,
});

export const THIRD_PARTY_NOTICES = 'THIRD-PARTY-NOTICES.txt';

/**
 * The licence notices of every npm package whose code is in the bundle (legalComments is 'none',
 * so none travel inside app.js): taken from esbuild's list of bundled files, each package's own
 * LICENSE file, sorted by name. The same inputs give the same bytes. A bundled package without a
 * licence file stops the build.
 */
export async function thirdPartyNotices(metafile) {
  const packages = new Map();
  for (const input of Object.keys(metafile.inputs)) {
    const m = /^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(input.replace(/\\/g, '/'));
    if (m && !m[2].startsWith('@synclife/')) packages.set(m[2], path.resolve(process.cwd(), m[1]));
  }
  const parts = [
    'SYNC LIFE: third-party notices',
    '',
    'The app bundle (app.js) contains code from the packages below; each is followed by its licence.',
    'The Inter font files are in fonts/, under the SIL Open Font License 1.1 (fonts/OFL.txt).',
    '',
  ];
  for (const name of [...packages.keys()].sort()) {
    const dir = packages.get(name);
    const pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));
    const file = (await readdir(dir)).sort().find((f) => /^(licen[sc]e|copying)(\.(md|txt))?$/i.test(f));
    if (!file) throw new Error(`${name}: no licence file to include in ${THIRD_PARTY_NOTICES}`);
    const text = (await readFile(path.join(dir, file), 'utf8')).replace(/\r\n/g, '\n').trim();
    parts.push('='.repeat(72), `${name} ${pkg.version} (${typeof pkg.license === 'string' ? pkg.license : 'see below'})`, '='.repeat(72), '', text, '');
  }
  return `${parts.join('\n')}\n`;
}

async function main() {
  const outdir = path.join(root, 'dist');
  await rm(outdir, { recursive: true, force: true });
  await mkdir(outdir, { recursive: true });
  const built = await esbuild.build(buildOptions({ metafile: true }));
  await copyFile(path.join(root, 'index.html'), path.join(outdir, 'index.html'));
  // The OFL asks for the licence to travel with the font files.
  await copyFile(path.join(root, 'fonts/OFL.txt'), path.join(outdir, 'fonts/OFL.txt'));
  await writeFile(path.join(outdir, THIRD_PARTY_NOTICES), await thirdPartyNotices(built.metafile));
  const css = await readFile(path.join(outdir, 'app.css'), 'utf8');
  if (!css.includes('--canvas')) throw new Error('Design tokens missing from app.css');

  if (single) {
    const html = await readFile(path.join(root, 'index.html'), 'utf8');
    const js = await readFile(path.join(outdir, 'app.js'), 'utf8');
    const css = await readFile(path.join(outdir, 'app.css'), 'utf8');
    // Function replacers so "$" sequences in the bundle are never treated as patterns.
    const inlined = html
      .replace('<link rel="stylesheet" href="./app.css" />', () => `<style>\n${css}\n</style>`)
      .replace('<script defer src="./app.js"></script>', () => `<script>\n${js.replace(/<\/script/gi, '<\\/script')}\n</script>`);
    if (inlined.includes('./app.js') || inlined.includes('./app.css')) {
      throw new Error('Single-file build failed to inline assets');
    }
    const singleDir = path.join(root, 'dist-single');
    await mkdir(singleDir, { recursive: true });
    await writeFile(path.join(singleDir, 'index.html'), inlined);
    console.log(`single-file build: dist-single/index.html (${(inlined.length / 1024).toFixed(0)} KB)`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
