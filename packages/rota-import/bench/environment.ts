// Test and benchmark environment (Node only). Every tool location comes from an option or
// an environment variable; nothing here knows about a particular build machine.
//   SYNCLIFE_CHROME              Chrome/Chromium executable (default /usr/bin/google-chrome,
//                                then Playwright's own Chromium)
//   SYNCLIFE_NPM_TOOLS           extra node_modules folder for optional tools that are not
//                                dependencies yet: pdfjs-dist, pdf-lib, sharp, @napi-rs/canvas
//   SYNCLIFE_TESSERACT           tesseract binary (default "tesseract" on PATH)
//   SYNCLIFE_REQUIRE_OCR_TOOLS=1 tests that need tesseract, Chrome or the vendored WebAssembly
//                                engine fail instead of skipping (see tests/helpers/tools.ts)
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { VENDORED_TESSERACT } from '../src/engines/vendor-manifest';
import { VENDOR_DIR } from '../src/node/tesseract-wasm-node';

const require = createRequire(import.meta.url);
export const NPM_TOOLS = process.env.SYNCLIFE_NPM_TOOLS || null;
export const DEFAULT_CHROME = '/usr/bin/google-chrome';
export const TESSERACT_BINARY = process.env.SYNCLIFE_TESSERACT || 'tesseract';

/** CommonJS module from node_modules, or from SYNCLIFE_NPM_TOOLS when set; null when absent. */
export function optionalRequire<T>(id: string): T | null {
  for (const p of [id, NPM_TOOLS ? join(NPM_TOOLS, id) : null]) {
    if (!p) continue;
    try {
      return require(p) as T;
    } catch {
      /* next location */
    }
  }
  return null;
}

/** ES module (by package subpath) from node_modules, or from SYNCLIFE_NPM_TOOLS when set. */
export async function optionalImport<T>(subpath: string): Promise<T | null> {
  for (const p of [subpath, NPM_TOOLS ? pathToFileURL(join(NPM_TOOLS, subpath)).href : null]) {
    if (!p) continue;
    try {
      return (await import(p)) as T;
    } catch {
      /* next location */
    }
  }
  return null;
}

/** Launches Chrome: SYNCLIFE_CHROME only when set; otherwise /usr/bin/google-chrome, then Playwright's Chromium. */
export async function launchChrome(): Promise<Browser | null> {
  const explicit = process.env.SYNCLIFE_CHROME;
  const options = explicit ? [{ executablePath: explicit }] : [...(existsSync(DEFAULT_CHROME) ? [{ executablePath: DEFAULT_CHROME }] : []), {}];
  for (const o of options) {
    try {
      return await chromium.launch(o);
    } catch {
      /* next option */
    }
  }
  return null;
}

/** Tesseract CLI version, or null when it cannot be run. */
export function tesseractVersion(): string | null {
  const r = spawnSync(TESSERACT_BINARY, ['--version'], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  return /tesseract\s+v?([\d.]+)/i.exec(`${r.stdout}${r.stderr}`)?.[1] ?? 'unknown';
}

/** True when every vendored WebAssembly file is present with its pinned SHA-256. */
export function vendoredWasmOk(): boolean {
  return Object.entries(VENDORED_TESSERACT.files).every(([name, sha]) => {
    const file = join(VENDOR_DIR, name);
    return existsSync(file) && createHash('sha256').update(readFileSync(file)).digest('hex') === sha;
  });
}
