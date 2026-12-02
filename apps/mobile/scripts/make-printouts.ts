// Makes the SYNTHETIC rota printouts for the device test plan (docs/platform/DEVICE-TEST-PLAN.md):
//   node --import tsx apps/mobile/scripts/make-printouts.ts
// Renders the UI's own synthetic sample rotas (apps/ui/src/data/sampleRota.ts, fixed clock
// 1 Dec 2026) word by word, the same way verify-pwa/verify-mobile do, and writes
//   docs/platform/device-test/printouts/<id>.png   (for a screen or a print at any size)
//   docs/platform/device-test/printouts/<id>.pdf   (A4 portrait, the image across the page)
//   docs/platform/device-test/printouts/expected.json (what each printout says, cell by cell)
// Nothing here is a real rota, person or workplace.
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderSyntheticRota } from '../../../packages/platform/tooling/shell-ocr-checks';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const OUT = path.join(REPO, 'docs/platform/device-test/printouts');

const PRINTOUTS = [
  { id: 'rota-a-jamie-week', who: { member: 'first' as const, name: 'Jamie' }, viewAs: 'Jamie', note: 'Personal week table (5 days). Sign in as nobody: the demo household, viewing as Jamie (default).' },
  { id: 'rota-b-sam-fortnight', who: { member: 'second' as const, name: 'Sam' }, viewAs: 'Sam', note: 'Ward grid, two weeks, nine synthetic colleagues; Sam’s row is "SAM R.". Settings > Viewing as > Sam first.' },
];

async function main(): Promise<void> {
  let browser;
  try {
    browser = await chromium.launch();
  } catch {
    browser = await chromium.launch({ executablePath: process.env.SYNCLIFE_CHROME ?? '/usr/bin/google-chrome' });
  }
  await mkdir(OUT, { recursive: true });
  const expected: unknown[] = [];
  try {
    for (const p of PRINTOUTS) {
      const r = await renderSyntheticRota(browser, 3, p.who);
      await writeFile(path.join(OUT, `${p.id}.png`), r.png);
      const page = await browser.newPage();
      await page.setContent(
        `<!doctype html><html><head><style>@page{size:A4 portrait;margin:15mm}body{margin:0;font-family:sans-serif}img{width:100%}p{font-size:9pt;color:#555}</style></head><body>` +
          `<img src="data:image/png;base64,${r.png.toString('base64')}"><p>SYNTHETIC test printout ${p.id} for SYNC LIFE device tests. Not a real rota.</p></body></html>`,
      );
      await writeFile(path.join(OUT, `${p.id}.pdf`), await page.pdf({ format: 'A4', printBackground: true }));
      await page.close();
      expected.push({ id: p.id, viewAs: p.viewAs, note: p.note, title: r.title, row: r.personLabel, days: r.dates.map((date, i) => ({ date, printed: r.cells[i] })) });
      console.log(`wrote ${p.id}.png/.pdf (${r.words.length} words)`);
    }
  } finally {
    await browser.close();
  }
  await writeFile(path.join(OUT, 'expected.json'), `${JSON.stringify({ generatedBy: 'apps/mobile/scripts/make-printouts.ts', clock: '2026-12-01T10:30:00Z', synthetic: true, printouts: expected }, null, 2)}\n`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
