// External tools for the OCR tests. Mandatory tools (the Tesseract CLI, Chrome and the
// vendored WebAssembly engine) make a test FAIL when SYNCLIFE_REQUIRE_OCR_TOOLS=1 and
// they are missing; otherwise the test is skipped with a greppable reason. Optional tools
// (pdf.js, pdf-lib, sharp, @napi-rs/canvas: not dependencies until the owner approves
// them) only ever skip, always with the reason "OCR-TOOLS-SKIP: ...".
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Browser } from 'playwright';
import { launchChrome, optionalImport, optionalRequire, tesseractVersion, vendoredWasmOk } from '../../bench/environment';

export const REQUIRED_MODE = process.env.SYNCLIFE_REQUIRE_OCR_TOOLS === '1';
export type Tool = 'tesseract' | 'chrome' | 'wasm' | 'pdfjs' | 'pdf-lib' | 'sharp' | 'napi-canvas';
export const MANDATORY_TOOLS: readonly Tool[] = ['tesseract', 'chrome', 'wasm'];

let browser: Promise<Browser | null> | null = null;
/** One shared Chrome per test file; close it with closeChrome() in an after() hook. */
export function chrome(): Promise<Browser | null> {
  return (browser ??= launchChrome());
}
export async function closeChrome(): Promise<void> {
  const b = browser ? await browser : null;
  browser = null;
  if (b) await b.close();
}

const cache = new Map<Tool, Promise<boolean>>();
export function available(tool: Tool): Promise<boolean> {
  let p = cache.get(tool);
  if (!p) {
    p = (async () => {
      switch (tool) {
        case 'tesseract':
          return tesseractVersion() !== null;
        case 'chrome':
          return (await chrome()) !== null;
        case 'wasm':
          return vendoredWasmOk();
        case 'pdfjs':
          return (await optionalImport('pdfjs-dist/legacy/build/pdf.mjs')) !== null;
        case 'pdf-lib':
          return optionalRequire('pdf-lib') !== null;
        case 'sharp':
          return optionalRequire('sharp') !== null;
        case 'napi-canvas':
          return optionalRequire('@napi-rs/canvas') !== null;
      }
    })();
    cache.set(tool, p);
  }
  return p;
}

/**
 * Call at the start of a test that needs tools. Returns true when all are present. When a
 * mandatory tool is missing in required mode the test fails; otherwise it is skipped.
 */
export async function needTools(t: TestContext, ...tools: Tool[]): Promise<boolean> {
  const missing: Tool[] = [];
  for (const tool of tools) if (!(await available(tool))) missing.push(tool);
  if (!missing.length) return true;
  const mandatory = missing.filter((m) => MANDATORY_TOOLS.includes(m));
  if (mandatory.length && REQUIRED_MODE) {
    assert.fail(`OCR-TOOLS-MISSING: ${mandatory.join(', ')} not available and SYNCLIFE_REQUIRE_OCR_TOOLS=1`);
  }
  t.skip(`OCR-TOOLS-SKIP: missing ${missing.join(', ')}${mandatory.length ? ' (set SYNCLIFE_REQUIRE_OCR_TOOLS=1 to fail instead)' : ' (optional tool, not a dependency yet)'}`);
  return false;
}
