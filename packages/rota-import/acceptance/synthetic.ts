// ISS-062: a synthetic acceptance set in exactly the owner's format (documents + truth.json),
// rendered locally by Chrome from fictional rotas. CI runs the harness on it; anyone can use it
// to try the harness before using real documents.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { renderHtml } from '../fixtures/builder';
import { PHOTO_PRESETS } from '../fixtures/photo';
import { SAM_TEMPLATE } from '../fixtures/rotas';
import { BENCH_FORMATS } from '../bench/formats';
import { renderPhoto, renderScreen } from '../bench/render';
import { TRUTH_FILE } from './harness';
import { TRUTH_FORMAT, type AcceptanceTruth, type TruthEntry } from './truth';

const format = (prefix: string) => BENCH_FORMATS.find((f) => f.name.startsWith(prefix))!;

/** What the owner would write for a document: date, code, and times only where they differ from the template. */
function entriesFor(prefix: string): TruthEntry[] {
  return format(prefix).truth.map((t) => {
    const def = SAM_TEMPLATE.codes.find((c) => c.code === t.code)!;
    const e: TruthEntry = { date: t.date, code: t.code! };
    if (t.start && t.start !== def.start) e.start = t.start;
    if (t.end && t.end !== def.end) e.end = t.end;
    return e;
  });
}

/**
 * Writes a screenshot (format A), two photos (B moderate, D mild; PNG so no JPEG decoder is
 * needed in Node) and, with `pdf: true`, a Chrome-printed PDF (format D) plus truth.json.
 */
export async function writeSyntheticSet(dir: string, browser: Browser, options: { pdf?: boolean } = {}): Promise<AcceptanceTruth> {
  mkdirSync(dir, { recursive: true });
  const documents: AcceptanceTruth['documents'] = [];
  const a = format('A');
  const shot = await renderScreen(browser, a.spec, a.style, 1);
  writeFileSync(join(dir, 'screenshot-a.png'), shot.bytes);
  documents.push({ file: 'screenshot-a.png', entries: entriesFor('A') });
  for (const [prefix, preset, file] of [['B', 'moderate', 'photo-b.png'], ['D', 'mild', 'photo-d.png']] as const) {
    const f = format(prefix);
    const photo = await renderPhoto(browser, f.spec, f.style, PHOTO_PRESETS[preset], 1.5);
    writeFileSync(join(dir, file), photo.bytes);
    documents.push({ file, entries: entriesFor(prefix) });
  }
  if (options.pdf) {
    const d = format('D');
    const page = await browser.newPage();
    await page.setContent(renderHtml(d.spec, { ...d.style, fontSize: Math.min(11, d.style.fontSize ?? 11) }));
    writeFileSync(join(dir, 'printed-d.pdf'), new Uint8Array(await page.pdf({ format: 'A4', landscape: true, printBackground: true })));
    await page.close();
    documents.push({ file: 'printed-d.pdf', entries: entriesFor('D') });
  }
  const truth: AcceptanceTruth = {
    format: TRUTH_FORMAT,
    version: 1,
    importedOn: '2026-12-01',
    template: { personAliases: SAM_TEMPLATE.personAliases, zone: SAM_TEMPLATE.zone, codes: SAM_TEMPLATE.codes },
    otherNames: [...new Set(BENCH_FORMATS.flatMap((f) => f.otherStaff))],
    documents,
  };
  writeFileSync(join(dir, TRUTH_FILE), JSON.stringify(truth, null, 2));
  return truth;
}
