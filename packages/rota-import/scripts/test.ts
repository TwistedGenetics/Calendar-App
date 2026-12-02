// Runs the rota-import tests and ends with one summary line of what ran and what was
// skipped, and which OCR tools this machine has. For CI:
//   SYNCLIFE_REQUIRE_OCR_TOOLS=1 SYNCLIFE_CHROME=/usr/bin/google-chrome \
//     node --import tsx packages/rota-import/scripts/test.ts
// Exit code 1 when any test fails (in required mode a missing tesseract, Chrome or vendored
// WebAssembly engine is a failure, never a skip).
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import { launchChrome, optionalImport, optionalRequire, tesseractVersion, vendoredWasmOk } from '../bench/environment';

const here = dirname(fileURLToPath(import.meta.url));
const testsDir = join(here, '..', 'tests');
const files = (process.argv.slice(2).filter((a) => a !== '--').length ? process.argv.slice(2).filter((a) => a !== '--') : readdirSync(testsDir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.test.ts')).map((f) => join(testsDir, f))).sort();

async function tools(): Promise<string> {
  const chrome = await launchChrome();
  const chromeVersion = chrome ? chrome.version() : null;
  await chrome?.close();
  const yes = (b: boolean) => (b ? 'yes' : 'no');
  return [
    `tesseract=${tesseractVersion() ?? 'no'}`,
    `chrome=${chromeVersion ?? 'no'}`,
    `wasm=${yes(vendoredWasmOk())}`,
    `pdfjs=${yes((await optionalImport('pdfjs-dist/legacy/build/pdf.mjs')) !== null)}`,
    `pdf-lib=${yes(optionalRequire('pdf-lib') !== null)}`,
    `sharp=${yes(optionalRequire('sharp') !== null)}`,
    `napi-canvas=${yes(optionalRequire('@napi-rs/canvas') !== null)}`,
  ].join(' ');
}

interface TestEvent {
  type: string;
  data: { name: string; nesting: number; skip?: string | boolean; todo?: string | boolean; details?: { type?: string } };
}

const reporter = new spec();
reporter.pipe(process.stdout);
let passed = 0;
let failed = 0;
const skipped = new Map<string, number>();
for await (const event of run({ files }) as AsyncIterable<TestEvent>) {
  const d = event.data;
  if ((event.type === 'test:pass' || event.type === 'test:fail') && d.details?.type !== 'suite') {
    if (event.type === 'test:fail') failed++;
    else if (d.skip !== undefined && d.skip !== false) {
      const reason = typeof d.skip === 'string' ? d.skip : 'skipped';
      skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
    } else passed++;
  }
  reporter.write(event);
}
reporter.end();
await new Promise((resolve) => reporter.on('end', resolve));
const skipCount = [...skipped.values()].reduce((a, b) => a + b, 0);
const reasons = [...skipped.entries()].map(([r, n]) => `${n}x ${r}`).join(' | ');
const mode = process.env.SYNCLIFE_REQUIRE_OCR_TOOLS === '1' ? 'on' : 'off';
process.stdout.write(
  `\nROTA-IMPORT-TESTS: ${passed} passed, ${failed} failed, ${skipCount} skipped in ${files.length} files; required-mode=${mode}; tools ${await tools()}${reasons ? `; skipped: ${reasons}` : ''}\n`,
);
process.exitCode = failed ? 1 : 0;
