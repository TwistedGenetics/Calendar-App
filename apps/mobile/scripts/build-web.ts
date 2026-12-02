// Builds the web folder the Capacitor shell loads (capacitor.config.ts webDir):
//   node --import tsx apps/mobile/scripts/build-web.ts [--ui-dist <dir>] [--out <dir>]
// Input: apps/ui/dist (run `npm run build` first). Output: apps/mobile/dist/web with
//   app.js, app.css     the UI bundle, byte for byte (appearance unchanged)
//   native-ocr.js       registers the on-device recogniser (Vision / ML Kit) when the
//                       native plugins are in the app (src/native-ocr-entry.ts)
//   index.html          the UI page with <script defer src="./native-ocr.js"> before app.js
// No WebAssembly OCR here: phones use the native recognisers (ISS-029).
import * as esbuild from 'esbuild';
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sideEffectFreeWorkspacePackages } from '../../../packages/platform/tooling/esbuild-plugins';

const MOBILE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const APP_SCRIPT_ANCHOR = '<script defer src="./app.js"></script>';
export const NATIVE_OCR_SCRIPT_TAG = '<script defer src="./native-ocr.js"></script>';

export interface MobileWebBuild {
  outDir: string;
  files: string[];
}

export function insertNativeOcrScript(html: string): string {
  if (html.split(APP_SCRIPT_ANCHOR).length !== 2) throw new Error(`UI index.html: expected exactly one ${APP_SCRIPT_ANCHOR}`);
  if (html.includes('native-ocr.js')) throw new Error('UI index.html already loads native-ocr.js');
  // Deferred scripts run in document order: the engine is installed before app.js starts.
  return html.replace(APP_SCRIPT_ANCHOR, () => `${NATIVE_OCR_SCRIPT_TAG}\n    ${APP_SCRIPT_ANCHOR}`);
}

export async function buildMobileWeb(options: { uiDist?: string; outDir?: string; quiet?: boolean } = {}): Promise<MobileWebBuild> {
  const uiDist = path.resolve(options.uiDist ?? path.join(MOBILE_ROOT, '../ui/dist'));
  const outDir = path.resolve(options.outDir ?? path.join(MOBILE_ROOT, 'dist/web'));
  try {
    if (!(await stat(path.join(uiDist, 'index.html'))).isFile()) throw new Error('not a file');
  } catch {
    throw new Error(`UI bundle not found at ${uiDist}. Run \`npm run build\` at the repository root first.`);
  }
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const files: string[] = [];
  for (const name of await readdir(uiDist)) {
    if (name.startsWith('.') || name.endsWith('.map') || name === 'index.html') continue;
    if (!(await stat(path.join(uiDist, name))).isFile()) throw new Error(`Unexpected directory in the UI bundle: ${name}`);
    await copyFile(path.join(uiDist, name), path.join(outDir, name));
    files.push(name);
  }
  const script = await esbuild.build({
    entryPoints: [path.join(MOBILE_ROOT, 'src/native-ocr.ts')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2022', 'chrome111', 'safari16.4'],
    minify: true,
    legalComments: 'none',
    write: false,
    logLevel: 'silent',
    tsconfig: path.join(MOBILE_ROOT, 'tsconfig.json'),
    plugins: [sideEffectFreeWorkspacePackages()],
  });
  await writeFile(path.join(outDir, 'native-ocr.js'), script.outputFiles[0]!.contents);
  await writeFile(path.join(outDir, 'index.html'), insertNativeOcrScript(await readFile(path.join(uiDist, 'index.html'), 'utf8')));
  files.push('native-ocr.js', 'index.html');
  if (!options.quiet) console.log(`mobile web build: ${path.relative(process.cwd(), outDir) || '.'} (UI bundle unchanged + native-ocr.js)`);
  return { outDir, files: files.sort() };
}

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i > 0 ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildMobileWeb({
    ...(argValue('--ui-dist') ? { uiDist: argValue('--ui-dist')! } : {}),
    ...(argValue('--out') ? { outDir: argValue('--out')! } : {}),
  }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
