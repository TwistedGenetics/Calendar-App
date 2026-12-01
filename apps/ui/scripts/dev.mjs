// Development server: rebuilds on change and reloads the page.
//   npm run dev  ->  http://localhost:5173
import * as esbuild from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildOptions } from './build.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outdir = path.join(root, 'dist');
const port = Number(process.env.PORT ?? 5173);

await mkdir(outdir, { recursive: true });
await copyFile(path.join(root, 'index.html'), path.join(outdir, 'index.html'));

const ctx = await esbuild.context(
  buildOptions({
    minify: false,
    sourcemap: 'inline',
    define: { 'process.env.NODE_ENV': '"development"' },
    banner: { js: "new EventSource('/esbuild').addEventListener('change', () => location.reload());" },
  }),
);
await ctx.watch();
const { hosts } = await ctx.serve({ servedir: outdir, port, host: '127.0.0.1' });
console.log(`\nSYNC LIFE prototype running at http://${hosts[0] ?? 'localhost'}:${port}\n`);
