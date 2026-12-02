// Builds the OCR worker for an app bundle (Node, build time only):
//   node --import tsx packages/rota-import/scripts/bundle-worker.ts <outDir>
// writes <outDir>/rota-ocr-worker.js (classic worker script, no imports) and copies the
// vendored tesseract-core-*.js/.wasm and eng.traineddata next to it, after checking
// every file's SHA-256 against the pinned manifest. Serve the folder from the app's own
// origin; the app's Content-Security-Policy needs script-src 'self' 'wasm-unsafe-eval'
// and worker-src 'self' (no 'unsafe-eval').
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { VENDORED_TESSERACT } from '../src/engines/vendor-manifest';

const here = dirname(fileURLToPath(import.meta.url));
export const WORKER_ENTRY = join(here, '..', 'src', 'engines', 'tesseract-worker.ts');
export const VENDOR = join(here, '..', 'vendor', 'tesseract');

/** Bundles the worker entry to a classic (IIFE) script in memory. */
export async function bundleWorker(): Promise<string> {
  const result = await build({
    entryPoints: [WORKER_ENTRY],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    write: false,
    minify: true,
    logLevel: 'silent',
    tsconfig: join(here, '..', '..', '..', 'tsconfig.json'),
  });
  return result.outputFiles[0]!.text;
}

export async function verifyVendor(): Promise<void> {
  for (const [name, sha] of Object.entries(VENDORED_TESSERACT.files)) {
    const hex = createHash('sha256').update(await readFile(join(VENDOR, name))).digest('hex');
    if (hex !== sha) throw new Error(`${name}: SHA-256 mismatch`);
  }
}

async function main() {
  const out = process.argv[2];
  if (!out) throw new Error('usage: bundle-worker.ts <outDir>');
  const dir = resolve(out);
  await verifyVendor();
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'rota-ocr-worker.js'), await bundleWorker());
  for (const name of Object.keys(VENDORED_TESSERACT.files)) await copyFile(join(VENDOR, name), join(dir, name));
  process.stdout.write(`wrote ${dir}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  });
}
