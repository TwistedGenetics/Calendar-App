// Reports which OCR tools this run has, and fails in required mode
// (SYNCLIFE_REQUIRE_OCR_TOOLS=1) when a mandatory one is missing, so CI can never pass
// with the OCR tests silently skipped.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { available, closeChrome, MANDATORY_TOOLS, REQUIRED_MODE, type Tool } from './helpers/tools';
import { tesseractVersion } from '../bench/environment';

after(closeChrome);

test('OCR tools available to this run', async (t) => {
  const tools: Tool[] = ['tesseract', 'chrome', 'wasm', 'pdfjs', 'pdf-lib', 'sharp', 'napi-canvas'];
  const status = await Promise.all(tools.map(async (tool) => [tool, await available(tool)] as const));
  const line = status.map(([tool, ok]) => `${tool}=${ok ? (tool === 'tesseract' ? tesseractVersion() : 'yes') : 'no'}`).join(' ');
  t.diagnostic(`OCR-TOOLS: ${line} required-mode=${REQUIRED_MODE ? 'on' : 'off'}`);
  if (REQUIRED_MODE) {
    const missing = status.filter(([tool, ok]) => !ok && MANDATORY_TOOLS.includes(tool)).map(([tool]) => tool);
    assert.deepEqual(missing, [], `OCR-TOOLS-MISSING: ${missing.join(', ')}`);
  }
});
