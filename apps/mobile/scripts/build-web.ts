// Builds the web folder the Capacitor shell loads (capacitor.config.ts webDir):
//   node --import tsx apps/mobile/scripts/build-web.ts [--ui-dist <dir>] [--out <dir>] [--no-ocr] [--connect-src https://host[,https://host2]] [--diagnostics]
// Input: apps/ui/dist (run `npm run build` first). Output: apps/mobile/dist/web with
//   app.js, app.css     the UI bundle, byte for byte (appearance unchanged)
//   native-shell.js     registers what the native app provides, each part feature-detected
//                       (src/native-shell.ts): Keychain/Keystore secure storage and on-device
//                       OCR (Apple Vision / ML Kit)
//   ocr/                WebAssembly OCR fallback for phones whose native recogniser is not in
//                       the app (default; same verified files as the PWA; --no-ocr leaves it out)
//   index.html          the UI page with, right after <meta charset>: the CSP (src/csp.ts) and,
//                       in OCR builds, the synclife-ocr meta tag; native-shell.js before app.js
// The household server origin for connect-src is set at build time (--connect-src).
// --diagnostics (device-test builds only) adds <meta name="synclife-diagnostics" content="1">:
// native-shell.js then records content-free events on window.synclifeDiagnostics.
import { buildShellNotices, SHELL_NOTICES_FILE } from '../../../packages/platform/tooling/shell-notices';
import { listUiBundleFiles } from '../../../packages/platform/tooling/ui-bundle';
import * as esbuild from 'esbuild';
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sideEffectFreeWorkspacePackages } from '../../../packages/platform/tooling/esbuild-plugins';
import { buildOcrBundle, writeOcrBundle } from '../../../packages/platform/tooling/ocr-assets';
import { findInlineCode } from '../../web/src/html';
import config from '../capacitor.config';
import { appOriginsFromConfig, buildMobileCsp } from '../src/csp';

const MOBILE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CHARSET_ANCHOR = '<meta charset="utf-8" />';
export const APP_SCRIPT_ANCHOR = '<script defer src="./app.js"></script>';
export const NATIVE_SHELL_SCRIPT_TAG = '<script defer src="./native-shell.js"></script>';

export interface MobileWebOptions {
  uiDist?: string;
  outDir?: string;
  /** Ship the WebAssembly OCR fallback (default true). */
  ocr?: boolean;
  connectSrc?: string[];
  /** Device-test builds: content-free diagnostics on window.synclifeDiagnostics. */
  diagnostics?: boolean;
  quiet?: boolean;
}

export interface MobileWebBuild {
  outDir: string;
  files: string[];
  csp: string;
  ocrMeta: string | null;
}

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Inserts the CSP (and OCR) meta tags after the charset and native-shell.js before app.js. */
export function transformMobileIndexHtml(html: string, options: { csp: string; ocrMeta?: string | null; diagnostics?: boolean }): string {
  for (const anchor of [CHARSET_ANCHOR, APP_SCRIPT_ANCHOR]) {
    if (html.split(anchor).length !== 2) throw new Error(`UI index.html: expected exactly one ${anchor}`);
  }
  if (html.includes('native-shell.js') || /http-equiv="Content-Security-Policy"/i.test(html) || html.includes('name="synclife-ocr"')) {
    throw new Error('UI index.html already has shell tags');
  }
  const inline = findInlineCode(html);
  if (inline.length) throw new Error(`UI index.html has ${inline.join(', ')}; the mobile CSP allows none`);
  // The policy follows <meta charset>, so it governs every element and script after it
  // (Capacitor's fallback inline bridge, if any, is placed directly after <head>, before it).
  const tags = [`<meta http-equiv="Content-Security-Policy" content="${escapeAttr(options.csp)}" />`];
  if (options.ocrMeta) tags.push(`<meta name="synclife-ocr" content="${escapeAttr(options.ocrMeta)}" />`);
  if (options.diagnostics) tags.push('<meta name="synclife-diagnostics" content="1" />');
  return html
    .replace(CHARSET_ANCHOR, () => `${CHARSET_ANCHOR}\n    ${tags.join('\n    ')}`)
    .replace(APP_SCRIPT_ANCHOR, () => `${NATIVE_SHELL_SCRIPT_TAG}\n    ${APP_SCRIPT_ANCHOR}`);
}

export async function buildMobileWeb(options: MobileWebOptions = {}): Promise<MobileWebBuild> {
  const uiDist = path.resolve(options.uiDist ?? path.join(MOBILE_ROOT, '../ui/dist'));
  const outDir = path.resolve(options.outDir ?? path.join(MOBILE_ROOT, 'dist/web'));
  try {
    if (!(await stat(path.join(uiDist, 'index.html'))).isFile()) throw new Error('not a file');
  } catch {
    throw new Error(`UI bundle not found at ${uiDist}. Run \`npm run build\` at the repository root first.`);
  }
  const ocr = options.ocr ?? true;
  const bundle = ocr ? await buildOcrBundle() : null;
  const csp = buildMobileCsp({ ocr, connectSrc: options.connectSrc ?? [], origins: appOriginsFromConfig(config) });
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const files: string[] = [];
  // Top-level files, plus self-hosted fonts and their licence in fonts/.
  for (const name of await listUiBundleFiles(uiDist)) {
    await mkdir(path.dirname(path.join(outDir, name)), { recursive: true });
    await copyFile(path.join(uiDist, name), path.join(outDir, name));
    files.push(name);
  }
  await writeFile(path.join(outDir, SHELL_NOTICES_FILE), await buildShellNotices('mobile'));
  files.push(SHELL_NOTICES_FILE);
  const script = await esbuild.build({
    entryPoints: [path.join(MOBILE_ROOT, 'src/native-shell.ts')],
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
  await writeFile(path.join(outDir, 'native-shell.js'), script.outputFiles[0]!.contents);
  const html = transformMobileIndexHtml(await readFile(path.join(uiDist, 'index.html'), 'utf8'), { csp, ocrMeta: bundle?.meta ?? null, diagnostics: options.diagnostics === true });
  await writeFile(path.join(outDir, 'index.html'), html);
  files.push('native-shell.js', 'index.html');
  if (bundle) files.push(...(await writeOcrBundle(outDir, bundle)).map((f) => path.relative(outDir, f)));
  if (!options.quiet) {
    console.log(
      `mobile web build: ${path.relative(process.cwd(), outDir) || '.'} (UI bundle unchanged + native-shell.js; ` +
        (bundle ? "WebAssembly OCR fallback in ocr/, 'wasm-unsafe-eval' on" : 'strict build without OCR') +
        (options.diagnostics ? '; DIAGNOSTICS on: device tests only)' : ')'),
    );
  }
  return { outDir, files: files.sort(), csp, ocrMeta: bundle?.meta ?? null };
}

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i > 0 ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const connect = argValue('--connect-src');
  buildMobileWeb({
    ...(argValue('--ui-dist') ? { uiDist: argValue('--ui-dist')! } : {}),
    ...(argValue('--out') ? { outDir: argValue('--out')! } : {}),
    ocr: !process.argv.includes('--no-ocr'),
    connectSrc: connect ? connect.split(',') : [],
    diagnostics: process.argv.includes('--diagnostics'),
  }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
