// ISS-062: real-world rota recognition acceptance harness (local only).
//   documents + truth.json in a git-ignored folder -> the same adapter the app uses, with a
//   local engine (vendored WebAssembly Tesseract, or the Tesseract CLI) -> per-document metrics.
// Nothing leaves the machine: no network, no upload, no cache. The report holds counts only:
// no file names, colleague names, dates, codes or OCR text, unless the owner asks for details
// (`details`: which fields were wrong) or text (`showText`: what was read) for their own screen.
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, existsSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import type { DraftBatch, Instant } from '@synclife/contracts';
import { createPdfJsSource, createRotaAdapter, type OcrEngine, type PdfJsLike, type RotaAdapterOptions } from '../src/index';
import { createNodeImageDecoder, createNodeTesseractWasmEngine, TesseractCliOcrEngine } from '../src/node/index';
import { optionalImport, TESSERACT_BINARY } from '../bench/environment';
import { pair, score, type Scores } from '../bench/metrics';
import { parseTruth, type PreparedTruth } from './truth';

export const TRUTH_FILE = 'truth.json';

export interface AcceptanceOptions {
  /** Local engine: 'wasm' (the app's vendored WebAssembly Tesseract, default) or 'cli' (Tesseract CLI). */
  engine?: 'wasm' | 'cli';
  /** Proposed pass target for exact entries (share of truth entries). Default 0.85. */
  target?: number;
  /** Show which fields were wrong (dates, codes, times): the owner's own screen only. */
  details?: boolean;
  /** Show the text read for the owner's row and the warnings: the owner's own screen only. */
  showText?: boolean;
  /** Import time. Default: `importedOn` from the truth file at 09:00 UTC, else now. */
  now?: Instant;
}

export interface DocumentResult {
  /** "doc 1", "doc 2", ... (file names can be personal, so they are not reported). */
  label: string;
  kind: 'image' | 'pdf';
  ms: number;
  rowFound: boolean;
  truthEntries: number;
  predictedEntries: number;
  exactEntries: number;
  /** Exact and needing no answer from the user. */
  importableAsIs: number;
  /** Values read differently from the truth (the number that must be 0). */
  wrongValues: number;
  /** Entries the user has to answer (a field left empty rather than guessed). */
  unresolved: number;
  /** Truth entries with nothing read for that day. */
  missing: number;
  /** Colleague names found anywhere in the output; null when the truth file lists none. */
  leaks: number | null;
  warningCodes: string[];
  /** Failure reason when the document could not be read at all. */
  error?: string;
  wrong?: Scores['wrong'];
  text?: string[];
}

export interface AcceptanceReport {
  tool: 'synclife rota acceptance harness';
  engine: string;
  target: number;
  documents: DocumentResult[];
  totals: { documents: number; truthEntries: number; exactEntries: number; exactRate: number; wrongValues: number; unresolved: number; missing: number; leaks: number | null; unreadable: number };
  /** Gate criteria: no wrong values, no leaks, every document read, exact-entry rate at or above target. */
  pass: boolean;
  failed: string[];
}

/** True when `path` is inside a git checkout and not ignored (so a file there could be committed by mistake). */
export function trackedByGit(path: string): boolean {
  const abs = resolve(path);
  // git needs an existing folder to start from: the nearest existing parent of the path.
  let from = dirname(abs);
  while (!existsSync(from) && dirname(from) !== from) from = dirname(from);
  try {
    execFileSync('git', ['-C', from, 'rev-parse', '--is-inside-work-tree'], { stdio: 'ignore' });
  } catch {
    return false; // not in a git checkout at all
  }
  try {
    execFileSync('git', ['-C', from, 'check-ignore', '-q', '--no-index', abs], { stdio: 'ignore' });
    return false; // ignored
  } catch {
    return true;
  }
}

const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.tif': 'image/tiff', '.tiff': 'image/tiff' };

function engineFor(name: 'wasm' | 'cli'): OcrEngine {
  return name === 'cli' ? new TesseractCliOcrEngine({ binary: TESSERACT_BINARY }) : createNodeTesseractWasmEngine();
}

/** Loads and checks `dir/truth.json`. Refuses a folder git could commit. */
export function loadTruth(dir: string): { ok: true; value: PreparedTruth } | { ok: false; issues: string[] } {
  const file = join(dir, TRUTH_FILE);
  if (trackedByGit(file)) return { ok: false, issues: [`${TRUTH_FILE} is in a folder git does not ignore. Use packages/rota-import/acceptance/private/ (or a folder outside the repository).`] };
  if (!existsSync(file)) return { ok: false, issues: [`No ${TRUTH_FILE} in the acceptance folder.`] };
  return parseTruth(readFileSync(file, 'utf8'));
}

export async function runAcceptance(dir: string, prepared: PreparedTruth, options: AcceptanceOptions = {}): Promise<AcceptanceReport> {
  const engineName = options.engine ?? 'wasm';
  const target = options.target ?? 0.85;
  const engine = engineFor(engineName);
  const pdfjs = await optionalImport<PdfJsLike>('pdfjs-dist/legacy/build/pdf.mjs');
  const now = options.now ?? (prepared.truth.importedOn ? `${prepared.truth.importedOn}T09:00:00Z` : new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'));
  const others = (prepared.truth.otherNames ?? []).map((n) => n.trim().toUpperCase()).filter(Boolean);
  const documents: DocumentResult[] = [];
  try {
    for (const [i, doc] of prepared.truth.documents.entries()) {
      const label = `doc ${i + 1}`;
      const expected = prepared.expected[i]!;
      const path = join(dir, basename(doc.file));
      const ext = extname(doc.file).toLowerCase();
      const kind: 'image' | 'pdf' = ext === '.pdf' ? 'pdf' : 'image';
      const base: DocumentResult = { label, kind, ms: 0, rowFound: false, truthEntries: expected.length, predictedEntries: 0, exactEntries: 0, importableAsIs: 0, wrongValues: 0, unresolved: 0, missing: expected.length, leaks: others.length ? 0 : null, warningCodes: [] };
      if (trackedByGit(path)) {
        documents.push({ ...base, error: 'not_in_ignored_folder' });
        continue;
      }
      if (!existsSync(path) || (kind === 'image' && !IMAGE_TYPES[ext])) {
        documents.push({ ...base, error: existsSync(path) ? 'unsupported_type' : 'file_missing' });
        continue;
      }
      if (kind === 'pdf' && !pdfjs) {
        documents.push({ ...base, error: 'pdf_reader_missing' });
        continue;
      }
      const bytes = new Uint8Array(readFileSync(path));
      const adapterOptions: RotaAdapterOptions = { ocrEngine: engine, imageDecoder: createNodeImageDecoder(), ...(pdfjs ? { pdf: createPdfJsSource(pdfjs) } : {}) };
      const adapter = createRotaAdapter(adapterOptions);
      const t0 = performance.now();
      const r = await adapter.extractDetailed(kind === 'pdf' ? { kind: 'pdf', name: 'document.pdf', bytes } : { kind: 'image', name: 'document', mimeType: IMAGE_TYPES[ext]!, bytes }, prepared.template, { calendarId: prepared.template.id, now });
      const ms = Math.round(performance.now() - t0);
      if (!r.ok) {
        documents.push({ ...base, ms, error: r.error.reason ?? r.error.code });
        continue;
      }
      documents.push(resultFor(base, ms, r.value.batch, JSON.stringify({ ...r.value, page: null }), expected, others, options));
    }
  } finally {
    await engine.dispose?.();
  }
  const sum = (f: (d: DocumentResult) => number) => documents.reduce((n, d) => n + f(d), 0);
  const totals = {
    documents: documents.length,
    truthEntries: sum((d) => d.truthEntries),
    exactEntries: sum((d) => d.exactEntries),
    exactRate: 0,
    wrongValues: sum((d) => d.wrongValues),
    unresolved: sum((d) => d.unresolved),
    missing: sum((d) => d.missing),
    leaks: others.length ? sum((d) => d.leaks ?? 0) : null,
    unreadable: documents.filter((d) => d.error).length,
  };
  totals.exactRate = Math.round((totals.exactEntries / Math.max(1, totals.truthEntries)) * 1000) / 1000;
  const failed: string[] = [];
  if (totals.wrongValues) failed.push(`${totals.wrongValues} wrong value(s): must be 0`);
  if (totals.leaks) failed.push(`colleague names in the output of ${documents.filter((d) => d.leaks).length} document(s): must be 0`);
  if (totals.unreadable) failed.push(`${totals.unreadable} document(s) could not be read`);
  if (totals.exactRate < target) failed.push(`exact entries ${(totals.exactRate * 100).toFixed(1)}% below the ${(target * 100).toFixed(0)}% target`);
  return { tool: 'synclife rota acceptance harness', engine: engine.name, target, documents, totals, pass: failed.length === 0, failed };
}

function resultFor(base: DocumentResult, ms: number, batch: DraftBatch, json: string, expected: PreparedTruth['expected'][number], others: string[], options: AcceptanceOptions): DocumentResult {
  const s = score(batch, expected);
  const upper = json.toUpperCase();
  const out: DocumentResult = {
    ...base,
    ms,
    rowFound: batch.personRow.value !== null,
    predictedEntries: batch.shifts.length,
    exactEntries: s.exactEntries,
    importableAsIs: s.importableAsIs,
    wrongValues: s.wrongValues,
    unresolved: batch.shifts.filter((x) => x.unresolved.length).length,
    missing: pair(batch, expected).filter((p) => p.t && !p.p).length,
    leaks: others.length ? others.filter((n) => upper.includes(n)).length : null,
    warningCodes: [...new Set(batch.warnings.map((w) => w.code))].sort(),
  };
  if (options.details) out.wrong = s.wrong;
  if (options.showText) {
    out.text = [
      ...batch.shifts.map((x) => `${x.date.value ?? '?'}: ${[x.code.evidence?.text, x.start.evidence?.text].filter(Boolean).join(' | ') || '(blank)'} -> ${[x.code.value, x.start.value, x.end.value].filter(Boolean).join(' ') || '(needs an answer)'}`),
      ...batch.warnings.map((w) => `warning: ${w.message}`),
    ];
  }
  return out;
}

/** Plain-text report. Counts only unless the report was made with `details` or `showText`. */
export function formatReport(r: AcceptanceReport): string {
  const lines = [`Rota acceptance (${r.engine}), target ${(r.target * 100).toFixed(0)}% exact entries, 0 wrong values, 0 leaks`];
  lines.push('| Doc | Kind | ms | Row | Truth | Read | Exact | As is | Wrong | Unresolved | Missing | Leaks | Warnings |');
  lines.push('|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|');
  for (const d of r.documents) {
    if (d.error) {
      lines.push(`| ${d.label} | ${d.kind} | ${d.ms} | not read: ${d.error} | ${d.truthEntries} | | | | | | ${d.missing} | | |`);
      continue;
    }
    lines.push(`| ${d.label} | ${d.kind} | ${d.ms} | ${d.rowFound ? 'found' : 'not found'} | ${d.truthEntries} | ${d.predictedEntries} | ${d.exactEntries} | ${d.importableAsIs} | ${d.wrongValues} | ${d.unresolved} | ${d.missing} | ${d.leaks ?? 'n/a'} | ${d.warningCodes.join(', ')} |`);
  }
  const t = r.totals;
  lines.push(`Total: ${t.documents} document(s), ${t.exactEntries}/${t.truthEntries} exact (${(t.exactRate * 100).toFixed(1)}%), ${t.wrongValues} wrong, ${t.unresolved} unresolved, ${t.missing} missing, leaks ${t.leaks ?? 'not checked (no otherNames)'}, ${t.unreadable} unreadable.`);
  lines.push(r.pass ? 'PASS' : `FAIL: ${r.failed.join('; ')}`);
  for (const d of r.documents) {
    for (const w of d.wrong ?? []) lines.push(`  ${d.label} wrong ${w.field} on ${w.date ?? '?'}: read ${w.predicted}, truth ${w.truth ?? '(none)'}`);
    for (const x of d.text ?? []) lines.push(`  ${d.label} ${x}`);
  }
  return lines.join('\n');
}

/** Deletes the documents listed in the truth file and the truth file itself (after a run, on request). */
export function deleteDocuments(dir: string, prepared: PreparedTruth): number {
  let n = 0;
  for (const doc of prepared.truth.documents) {
    const p = join(dir, basename(doc.file));
    if (existsSync(p)) {
      rmSync(p);
      n++;
    }
  }
  rmSync(join(dir, TRUTH_FILE), { force: true });
  return n;
}
