// End-to-end synthetic OCR benchmark (Node only, local only, no network):
//   synthetic rota -> Chrome render (flat screenshot, synthetic photo or PDF), kept in memory
//   -> [decode + preprocess] -> OCR (Tesseract CLI or vendored WebAssembly) -> extract()
//   -> per-field precision/recall, exact date/time, wrong values, colleague leakage.
// Tools: Chrome (SYNCLIFE_CHROME), tesseract (SYNCLIFE_TESSERACT), and optionally pdf.js, pdf-lib and
// sharp from node_modules or SYNCLIFE_NPM_TOOLS (see bench/environment.ts).
// Usage (repository root):
//   node --import tsx packages/rota-import/bench/run.ts [--suite screen,photo,pdf] [--engines cli,wasm]
//        [--presets mild,moderate,hard] [--formats A,B,C,D] [--json]
import type { Browser } from 'playwright';
import { FIXTURE_NOW, IDS } from '@synclife/contracts/fixtures';
import type { DraftBatch } from '@synclife/contracts';
import { renderHtml } from '../fixtures/builder';
import { PHOTO_PRESETS } from '../fixtures/photo';
import { SAM_TEMPLATE } from '../fixtures/rotas';
import { createPdfJsSource, createRotaAdapter, type OcrEngine, type PdfJsLike, type RotaAdapterOptions } from '../src/index';
import { createNodeImageDecoder, createNodeTesseractWasmEngine, TesseractCliOcrEngine } from '../src/node/index';
import { BENCH_FORMATS, type BenchFormat } from './formats';
import { FIELDS, score, type Scores } from './metrics';
import { launchBrowser, renderPhoto, renderScreen, type Rendered } from './render';
import { optionalImport, optionalRequire, TESSERACT_BINARY, tesseractVersion } from './environment';

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
};
const suites = arg('suite', 'screen,photo,pdf').split(',');
const engines = arg('engines', 'cli,wasm').split(',');
const presets = arg('presets', 'mild,moderate,hard').split(',') as (keyof typeof PHOTO_PRESETS)[];
const formatKeys = arg('formats', 'A,B,C,D').split(',');
const asJson = process.argv.includes('--json');
const formats = BENCH_FORMATS.filter((f) => formatKeys.includes(f.name[0]!));

interface Run {
  suite: string;
  format: string;
  input: string;
  pipeline: string;
  imageSize: string;
  ms: number;
  personFound: boolean;
  otherStaffLeaked: boolean;
  warnings: string[];
  passes: string;
  scores: Scores | null;
  error?: string;
}

const pct = (x: number | null) => (x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`);
const ctx = { calendarId: IDS.samWork, now: FIXTURE_NOW };

async function evaluate(suite: string, format: BenchFormat, input: string, pipeline: string, size: string, options: RotaAdapterOptions, source: { kind: 'image'; bytes: Uint8Array; mimeType: string } | { kind: 'pdf'; bytes: Uint8Array }): Promise<Run> {
  const adapter = createRotaAdapter(options);
  const t0 = performance.now();
  const r = await adapter.extractDetailed(source.kind === 'image' ? { kind: 'image', name: 'bench', mimeType: source.mimeType, bytes: source.bytes } : { kind: 'pdf', name: 'bench.pdf', bytes: source.bytes }, SAM_TEMPLATE, ctx);
  const ms = Math.round(performance.now() - t0);
  if (!r.ok) return { suite, format: format.name, input, pipeline, imageSize: size, ms, personFound: false, otherStaffLeaked: false, warnings: [], passes: '', scores: null, error: r.error.message };
  const b: DraftBatch = r.value.batch;
  const json = JSON.stringify(r.value);
  return {
    suite,
    format: format.name,
    input,
    pipeline,
    imageSize: size,
    ms,
    personFound: b.personRow.value !== null,
    otherStaffLeaked: format.otherStaff.some((n) => json.includes(n)),
    warnings: [...new Set(b.warnings.map((w) => w.code))],
    passes: r.value.passes.map((p) => `${p.pass} ${p.resolved}/${p.entries}`).join('; '),
    scores: score(b, format.truth),
  };
}

async function main() {
  const browser: Browser | null = await launchBrowser();
  if (!browser) throw new Error('Chrome (Playwright) is required');
  const version = tesseractVersion();
  const hasCli = version !== null;
  const cli = new TesseractCliOcrEngine({ binary: TESSERACT_BINARY });
  const wasm = createNodeTesseractWasmEngine();
  const decoder = createNodeImageDecoder();
  const ocr: [string, OcrEngine][] = [];
  if (engines.includes('cli') && hasCli) ocr.push(['cli', cli]);
  if (engines.includes('wasm')) ocr.push(['wasm', wasm]);
  const runs: Run[] = [];
  const notes: string[] = [];
  if (!hasCli && engines.includes('cli')) notes.push('Tesseract CLI not found (SYNCLIFE_TESSERACT): CLI runs skipped.');
  try {
    for (const format of formats) {
      if (suites.includes('screen')) {
        const shot: Rendered = await renderScreen(browser, format.spec, format.style, 1);
        const size = `${shot.width}x${shot.height}`;
        for (const [name, engine] of ocr) {
          runs.push(await evaluate('screen 1x', format, 'PNG screenshot', `${name}, no preprocessing`, size, { ocrEngine: engine }, { kind: 'image', bytes: shot.bytes, mimeType: shot.mimeType }));
          runs.push(await evaluate('screen 1x', format, 'PNG screenshot', `${name}, preprocessed`, size, { ocrEngine: engine, imageDecoder: decoder }, { kind: 'image', bytes: shot.bytes, mimeType: shot.mimeType }));
        }
      }
      if (suites.includes('photo')) {
        for (const preset of presets) {
          const photo = await renderPhoto(browser, format.spec, format.style, PHOTO_PRESETS[preset], 1.5, 80);
          const size = `${photo.width}x${photo.height}`;
          for (const [name, engine] of ocr) {
            if (name === 'cli') runs.push(await evaluate(`photo ${preset}`, format, 'JPEG q80', `${name}, no preprocessing`, size, { ocrEngine: engine }, { kind: 'image', bytes: photo.bytes, mimeType: photo.mimeType }));
            runs.push(await evaluate(`photo ${preset}`, format, 'JPEG q80', `${name}, preprocessed`, size, { ocrEngine: engine, imageDecoder: decoder }, { kind: 'image', bytes: photo.bytes, mimeType: photo.mimeType }));
          }
        }
      }
      if (suites.includes('pdf')) {
        const pdfjs = await optionalImport<PdfJsLike>('pdfjs-dist/legacy/build/pdf.mjs');
        if (!pdfjs && !notes.some((n) => n.startsWith('pdf.js'))) notes.push('pdf.js not found (node_modules or SYNCLIFE_NPM_TOOLS): PDF runs skipped.');
        if (pdfjs) {
          const page = await browser.newPage();
          await page.setContent(renderHtml(format.spec, { ...format.style, fontSize: Math.min(11, format.style.fontSize ?? 11) }));
          const pdf = new Uint8Array(await page.pdf({ format: 'A4', landscape: true, printBackground: true }));
          await page.close();
          runs.push(await evaluate('pdf text', format, 'Chrome PDF', 'pdf.js text layer (no OCR)', 'A4', { pdf: createPdfJsSource(pdfjs) }, { kind: 'pdf', bytes: pdf }));
          const pdfLib = optionalRequire<{ PDFDocument: { create(): Promise<{ embedPng(b: Uint8Array): Promise<{ width: number; height: number }>; addPage(s: [number, number]): { drawImage(i: unknown, o: Record<string, number>): void }; save(): Promise<Uint8Array> }> } }>('pdf-lib');
          if (!pdfLib && !notes.some((n) => n.startsWith('pdf-lib'))) notes.push('pdf-lib not found: scanned-PDF runs skipped.');
          if (pdfLib && hasCli) {
            const shot = await renderScreen(browser, format.spec, format.style, 1);
            const doc = await pdfLib.PDFDocument.create();
            const img = await doc.embedPng(shot.bytes);
            const w = 842;
            const h = Math.round((img.height / img.width) * (w - 40)) + 40;
            doc.addPage([w, h]).drawImage(img, { x: 20, y: 20, width: w - 40, height: h - 40 });
            runs.push(await evaluate('pdf scan', format, 'image-only PDF', 'pdf.js render x3 + preprocessed cli', 'A4-wide', { pdf: createPdfJsSource(pdfjs), ocrEngine: cli }, { kind: 'pdf', bytes: await doc.save() }));
          }
        }
      }
    }
  } finally {
    await browser.close();
    await wasm.dispose?.();
  }

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ tesseract: version, runs }, null, 2)}\n`);
    return;
  }
  const out: string[] = [];
  out.push(`Tesseract CLI ${version ?? 'not installed'}; WebAssembly tesseract.js-core 7.0.0; template ${SAM_TEMPLATE.name}; now ${FIXTURE_NOW}`);
  out.push('');
  out.push('| Suite | Format | Pipeline | Image px | ms | Row | Truth/pred | Exact entries | Exact date+time | Wrong values | Unresolved | Colleague leaked |');
  out.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of runs) {
    const s = r.scores;
    if (!s) {
      out.push(`| ${r.suite} | ${r.format} | ${r.pipeline} | ${r.imageSize} | ${r.ms} | error: ${r.error} | | | | | | |`);
      continue;
    }
    out.push(`| ${r.suite} | ${r.format} | ${r.pipeline} | ${r.imageSize} | ${r.ms} | ${r.personFound ? 'found' : 'NOT FOUND'} | ${s.truthEntries}/${s.predictedEntries} | ${s.exactEntries}/${s.truthEntries} (${pct(s.exactEntryRate)}) | ${s.exactDateTime}/${s.shiftsWithTimes} | **${s.wrongValues}** | ${s.unresolvedEntries} | ${r.otherStaffLeaked ? 'YES' : 'no'} |`);
  }
  out.push('');
  out.push(`| Suite | Format | Pipeline | ${FIELDS.map((f) => `${f} P / R`).join(' | ')} |`);
  out.push(`|---|---|---|${FIELDS.map(() => '---').join('|')}|`);
  for (const r of runs) if (r.scores) out.push(`| ${r.suite} | ${r.format} | ${r.pipeline} | ${FIELDS.map((f) => `${pct(r.scores!.fields[f].precision)} / ${pct(r.scores!.fields[f].recall)}`).join(' | ')} |`);
  out.push('');
  const totals = { runs: runs.length, wrong: 0, wrongPre: 0, leaked: 0 };
  for (const r of runs) {
    out.push(`- ${r.suite} ${r.format} [${r.pipeline}]: warnings [${r.warnings.join(', ')}]${r.passes ? `; passes: ${r.passes}` : ''}`);
    for (const w of r.scores?.wrong ?? []) out.push(`  - wrong ${w.field} on ${w.date ?? '(no date)'}: predicted ${w.predicted}, truth ${w.truth ?? '(none)'}`);
    totals.wrong += r.scores?.wrongValues ?? 0;
    if (!r.pipeline.includes('no preprocessing')) totals.wrongPre += r.scores?.wrongValues ?? 0;
    if (r.otherStaffLeaked) totals.leaked++;
  }
  out.push('');
  out.push(`Totals: ${totals.runs} runs; wrong values ${totals.wrong} (preprocessed and PDF pipelines: ${totals.wrongPre}); runs leaking a colleague: ${totals.leaked}.`);
  for (const n of notes) out.push(`Note: ${n}`);
  process.stdout.write(`${out.join('\n')}\n`);
}

main().catch((e: unknown) => {
  process.stderr.write(`benchmark failed: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
