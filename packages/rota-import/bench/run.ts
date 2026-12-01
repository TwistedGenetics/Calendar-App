// End-to-end synthetic OCR benchmark (Node only, local only):
//   synthetic HTML table -> PNG (Playwright + Chrome, kept in memory, never written)
//   -> TesseractCliOcrEngine -> extract() -> per-field precision/recall vs ground truth.
// Usage (from the repository root):
//   node --import tsx packages/rota-import/bench/run.ts [--scale 1,2] [--psm 3,4,11] [--json]
import { chromium, type Browser } from 'playwright';
import { FIXTURE_NOW, IDS } from '@synclife/contracts/fixtures';
import { renderHtml } from '../fixtures/builder';
import { SAM_TEMPLATE } from '../fixtures/rotas';
import { createRotaAdapter } from '../src/index';
import { TesseractCliOcrEngine } from '../src/node/index';
import { BENCH_FORMATS } from './formats';
import { FIELDS, score, type Scores } from './metrics';

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
};
const scales = arg('scale', '1,2').split(',').map(Number);
const psms = arg('psm', '3,4,11').split(',').map(Number);
const asJson = process.argv.includes('--json');

async function launch(): Promise<Browser> {
  try {
    return await chromium.launch();
  } catch {
    return await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
  }
}

interface Run {
  format: string;
  scale: number;
  psm: number;
  imageSize: string;
  ocrMs: number;
  ocrWords: number;
  personFound: boolean;
  otherStaffLeaked: boolean;
  warnings: string[];
  scores: Scores;
}

const pct = (x: number | null) => (x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`);

async function main() {
  const browser = await launch();
  const runs: Run[] = [];
  const engines = new Map(psms.map((psm) => [psm, new TesseractCliOcrEngine({ psm, threads: 1 })]));
  const version = await engines.get(psms[0]!)!.version();
  try {
    for (const format of BENCH_FORMATS) {
      for (const scale of scales) {
        // Wide viewport so the table keeps its natural width; the screenshot is cropped to the sheet.
        const page = await browser.newPage({ deviceScaleFactor: scale, viewport: { width: 3000, height: 1200 } });
        await page.setContent(renderHtml(format.spec, format.style));
        const sheet = page.locator('#sheet');
        const png = await sheet.screenshot({ type: 'png' });
        const box = (await sheet.boundingBox())!;
        const dims = [Math.round(box.width), Math.round(box.height)];
        await page.close();
        for (const psm of psms) {
          const engine = engines.get(psm)!;
          const t0 = performance.now();
          const ocr = await engine.recognize({ bytes: new Uint8Array(png), mimeType: 'image/png' });
          const ocrMs = Math.round(performance.now() - t0);
          if (!ocr.ok) throw new Error(`OCR failed for ${format.name}: ${ocr.error.message}`);
          // Same pipeline the app uses for image input, with the recognised document injected.
          const adapter = createRotaAdapter({ ocrEngine: { name: engine.name, recognize: async () => ocr } });
          const r = await adapter.extract({ kind: 'image', name: `${format.name}.png`, mimeType: 'image/png', bytes: new Uint8Array(png) }, SAM_TEMPLATE, { calendarId: IDS.samWork, now: FIXTURE_NOW });
          if (!r.ok) throw new Error(`extract failed for ${format.name}: ${r.error.message}`);
          const json = JSON.stringify(r.value);
          runs.push({
            format: format.name,
            scale,
            psm,
            imageSize: `${dims[0]! * scale}x${dims[1]! * scale}`,
            ocrMs,
            ocrWords: ocr.value.words.length,
            personFound: r.value.personRow.value !== null,
            otherStaffLeaked: format.otherStaff.some((n) => json.includes(n)),
            warnings: r.value.warnings.map((w) => w.code),
            scores: score(r.value, format.truth),
          });
        }
      }
    }
  } finally {
    await browser.close();
  }

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ tesseract: version, runs }, null, 2)}\n`);
    return;
  }
  const out: string[] = [];
  out.push(`Tesseract ${version ?? 'unknown'}; template ${SAM_TEMPLATE.name}; now ${FIXTURE_NOW}`);
  out.push('');
  out.push('| Format | Scale | PSM | Image px | OCR ms | Person row | Entries truth/pred | Exact entries | Exact date+time (shifts) | Importable as-is | Wrong values | Unresolved | Other staff leaked |');
  out.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of runs) {
    const s = r.scores;
    out.push(
      `| ${r.format} | ${r.scale}x | ${r.psm} | ${r.imageSize} | ${r.ocrMs} | ${r.personFound ? 'found' : 'NOT FOUND'} | ${s.truthEntries}/${s.predictedEntries} | ${s.exactEntries}/${s.truthEntries} (${pct(s.exactEntryRate)}) | ${s.exactDateTime}/${s.shiftsWithTimes} (${pct(s.exactDateTimeRate)}) | ${s.importableAsIs} | ${s.wrongValues} | ${s.unresolvedEntries} | ${r.otherStaffLeaked ? 'YES' : 'no'} |`,
    );
  }
  out.push('');
  out.push(`| Format | Scale | PSM | ${FIELDS.map((f) => `${f} P / R`).join(' | ')} |`);
  out.push(`|---|---|---|${FIELDS.map(() => '---').join('|')}|`);
  for (const r of runs) {
    out.push(`| ${r.format} | ${r.scale}x | ${r.psm} | ${FIELDS.map((f) => `${pct(r.scores.fields[f].precision)} / ${pct(r.scores.fields[f].recall)}`).join(' | ')} |`);
  }
  out.push('');
  for (const r of runs) {
    out.push(`- ${r.format} ${r.scale}x psm ${r.psm}: warnings [${[...new Set(r.warnings)].join(', ')}], ${r.ocrWords} OCR words`);
    for (const w of r.scores.wrong) out.push(`  - wrong ${w.field} on ${w.date ?? '(no date)'}: predicted ${w.predicted}, truth ${w.truth ?? '(none)'}`);
  }
  process.stdout.write(`${out.join('\n')}\n`);
}

main().catch((e: unknown) => {
  process.stderr.write(`benchmark failed: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
