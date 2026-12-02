// extract(): rota input -> validated DraftBatch. Only the user's own row is read;
// other staff rows are used for nothing except layout and never leave this function.
import { err, instantSchema, ok, parseDraftBatch, uuidSchema } from '@synclife/contracts';
import type { CalendarId, DraftBatch, DraftShift, FieldEvidence, Instant, LocalDate, OcrDocument, Result, RotaInput, RotaTemplate, RotaWarning } from '@synclife/contracts';
import { interpretCell, unresolvedFields, DEFAULT_THRESHOLDS, type Thresholds } from './cells';
import { addDays, formatHuman, localDateOf, resolveLocal } from './dates';
import { fingerprintBytes, fingerprintOcr } from './fingerprint';
import { uuidFromSeed } from './ids';
import { analyseLayout, rowIsCoherent, type Block, type TableRow } from './layout';
import {
  applySteps,
  cancelled,
  checkImageHeader,
  createCanvasImageDecoder,
  createInThreadPreparer,
  encodePng,
  resolveLimits,
  type Clock,
  type GrayImage,
  type ImageDecoder,
  type ImageLimits,
  type ImagePreparer,
  type PreprocessOptions,
  type PreprocessReport,
} from './image/index';

/** The browser canvas decoder when this runtime can decode images itself. */
export function autoImageDecoder(): ImageDecoder | undefined {
  const g = globalThis as { createImageBitmap?: unknown; OffscreenCanvas?: unknown; document?: unknown };
  return typeof g.createImageBitmap === 'function' && (g.OffscreenCanvas !== undefined || g.document !== undefined) ? createCanvasImageDecoder() : undefined;
}
import { findLegend, type LegendEntry } from './legend';
import { engineDecodes, isPdf, ocrError, recogniseWith, validateEngineDecodedImage, validateImage, validateOcrDocument, type OcrEngine, type OcrImage } from './ocr';
import { pdfAttempts, type PdfSource } from './pdf';
import { findPersonRow } from './person';
import { prefersMonthFirst, validateTemplate } from './template';
import { evidenceText, looksSuspicious, normaliseKey } from './text';
import { evidenceBox, lineText, toWords, type Line } from './words';

export interface ExtractOptions {
  ocrEngine?: OcrEngine;
  /**
   * Decodes images to pixels; with it, photos are preprocessed before OCR. 'auto': the
   * browser canvas decoder where the runtime has createImageBitmap, otherwise none.
   */
  imageDecoder?: ImageDecoder | 'auto';
  /** Budgets for untrusted images (pixels, sides, decode and preparation time). */
  limits?: Partial<ImageLimits>;
  /** Clock for the time budgets (tests). */
  clock?: Clock;
  /**
   * Prepares photos (decode + preprocess). Default: on the calling thread with `imageDecoder`.
   * Browsers: createBrowserImagePreparer() runs it in a worker (ISS-050).
   */
  imagePreparer?: ImagePreparer;
  /** Cancels reading (reason `cancelled`). */
  signal?: AbortSignal;
  /** false: send images to the engine as they are. Default: the passes in DEFAULT_PASSES. */
  preprocess?: false | { passes?: PreprocessPass[] };
  /** Reads PDFs (text layer, or rendered pages for OCR). */
  pdf?: PdfSource;
  newId: () => string;
  thresholds?: Thresholds;
}

export const MAX_PDF_BYTES = 25 * 1024 * 1024;

export interface ExtractContext {
  calendarId: CalendarId;
  now: Instant;
}

const MAX_SHIFTS = 400;
const MAX_WARNINGS = 200;

const HOW_NOTE = {
  exact: 'Matched a name in your template.',
  'ocr-tolerant': 'Matched a name in your template, allowing for recognition errors. Check it is your row.',
  initials: 'Matched a name in your template by initials. Check it is your row.',
  near: 'Close match to a name in your template. Check it is your row.',
} as const;

/** Which image the word boxes refer to (contract v0.3 `DraftBatch.page.kind`). */
export type PageKind = NonNullable<DraftBatch['page']>['kind'];

/** One way of reading the source: a recognised (or supplied) document, plus the page it was read from. */
type Attempt = () => Promise<Result<{ doc: OcrDocument; page: PageInfo | null; kind: PageKind }>>;

export interface PageInfo {
  /** Size of the image the word boxes (and every evidence box) refer to. */
  width: number;
  height: number;
  /** The normalised page (straightened, flattened) as PNG, for showing evidence; null when the source image was used as is. */
  png: () => Uint8Array | null;
  /** Maps a point of that page back to the original photo. */
  toSource: (p: { x: number; y: number }) => { x: number; y: number };
  report: PreprocessReport | null;
  /** Which reading was used, e.g. "photo: grey" or "pdf: text layer". */
  pass: string;
}


const recognise = (engine: OcrEngine, image: OcrImage, preprocessed: boolean, signal?: AbortSignal): Promise<Result<OcrDocument>> =>
  recogniseWith(engine, image, { preprocessed, ...(signal ? { signal } : {}) });

/** Image handed to the engine: preprocessed grey pixels, with the PNG encoded only if the engine asks for bytes. */
function preprocessedImage(image: GrayImage): OcrImage {
  let png: Uint8Array | null = null;
  const out = { mimeType: 'image/png', pixels: { width: image.width, height: image.height, channels: 1 as const, data: image.data } } as OcrImage;
  Object.defineProperty(out, 'bytes', { enumerable: true, get: () => (png ??= encodePng(image)) });
  return out;
}

async function prepareSource(input: RotaInput, opts: ExtractOptions): Promise<Result<{ fingerprint: string; attempts: Attempt[] }>> {
  if (typeof input !== 'object' || input === null || typeof (input as { kind?: unknown }).kind !== 'string') {
    return ocrError('unsupported_type', 'Unsupported rota input.');
  }
  switch (input.kind) {
    case 'pdf': {
      if (!(input.bytes instanceof Uint8Array) || input.bytes.length === 0 || !isPdf(input.bytes)) return err('invalid', 'The file is not a valid PDF.');
      if (input.bytes.length > MAX_PDF_BYTES) return err('invalid', 'The PDF is larger than 25 MB.');
      if (!opts.pdf) return err('invalid', 'Reading PDF rotas is not available in this build. Use a screenshot or photo of the rota instead.');
      return pdfAttempts(input.bytes, opts.pdf, opts);
    }
    case 'image': {
      if (!(input.bytes instanceof Uint8Array)) return ocrError('unreadable_image', 'The image is empty.');
      const engine = opts.ocrEngine;
      const bytes = input.bytes;
      // v0.3 `acceptsMimeTypes`: a type only the engine can decode (HEIC on iOS) goes to it as it is.
      if (engineDecodes(engine, String(input.mimeType ?? ''))) {
        const own = validateEngineDecodedImage(bytes, String(input.mimeType));
        if (!own.ok) return own;
        return ok({
          fingerprint: fingerprintBytes('image', bytes),
          attempts: [
            async () => {
              const doc = await recognise(engine!, { bytes, mimeType: own.value }, false, opts.signal);
              return doc.ok ? ok({ doc: doc.value, page: null, kind: 'source' as const }) : doc;
            },
          ],
        });
      }
      const checked = validateImage(bytes, String(input.mimeType ?? ''));
      if (!checked.ok) return checked;
      if (!engine) return ocrError('engine_unavailable', 'Reading rota images is not available in this build yet.');
      const fingerprint = fingerprintBytes('image', input.bytes);
      const limits = resolveLimits(opts.limits);
      // Every path checks the header first: an engine that decodes the bytes itself (the
      // WebAssembly worker, a native recogniser) never sees a decompression bomb either.
      const header = checkImageHeader(bytes, checked.value, limits);
      if (!header.ok) return header;
      const decoder = opts.imageDecoder === 'auto' ? autoImageDecoder() : opts.imageDecoder;
      const preparer = opts.imagePreparer ?? (decoder ? createInThreadPreparer(decoder, opts.clock ? { clock: opts.clock } : {}) : undefined);
      if (!preparer || opts.preprocess === false) {
        return ok({
          fingerprint,
          attempts: [
            async () => {
              const doc = await recognise(engine, { bytes, mimeType: checked.value }, false, opts.signal);
              return doc.ok ? ok({ doc: doc.value, page: null, kind: 'source' as const }) : doc;
            },
          ],
        });
      }
      const passes = opts.preprocess?.passes ?? DEFAULT_PASSES;
      return ok({
        fingerprint,
        attempts: passes.map((pass) => async () => {
          const pre = await preparer.prepare({ bytes, mimeType: checked.value, preprocess: { maxWorkingPixels: limits.maxDecodedPixels, ...pass.options }, limits, ...(opts.signal ? { signal: opts.signal } : {}) });
          if (!pre.ok) return pre;
          const doc = await recognise(engine, preprocessedImage(pre.value.image), true, opts.signal);
          if (!doc.ok) return doc;
          const image = pre.value.image;
          const transforms = pre.value.transforms;
          let png: Uint8Array | null = null;
          return ok({
            doc: doc.value,
            kind: 'normalised' as const,
            page: { width: image.width, height: image.height, png: () => (png ??= encodePng(image)), toSource: (p: { x: number; y: number }) => applySteps(transforms, p), report: pre.value.report, pass: `photo: ${pass.label}` },
          });
        }),
      });
    }
    case 'ocr': {
      const doc = validateOcrDocument(input.document);
      if (!doc.ok) return doc;
      return ok({ fingerprint: fingerprintOcr(doc.value), attempts: [async () => ok({ doc: doc.value, page: null, kind: 'source' as const })] });
    }
    default:
      return ocrError('unsupported_type', 'Unsupported rota input.');
  }
}

export interface PreprocessPass {
  label: string;
  options: PreprocessOptions;
}

/** One contrast-normalised grey reading. */
export const DEFAULT_PASSES: PreprocessPass[] = [{ label: 'grey', options: { output: 'gray' } }];

/**
 * Optional second reading (binarised, larger text), tried only when the first leaves entries
 * unresolved. Off by default: in the sprint-2 benchmark it never beat the grey reading.
 */
export const BINARY_PASS: PreprocessPass = { label: 'binary, larger text', options: { output: 'binary', targetTextHeight: 40 } };

const pageSize = (n: number) => Math.min(50_000, Math.max(1, Math.ceil(n)));

function addWarning(list: RotaWarning[], w: RotaWarning) {
  const message = w.message.length > 300 ? `${w.message.slice(0, 299)}…` : w.message;
  if (list.length < MAX_WARNINGS && !list.some((x) => x.code === w.code && x.message === message)) list.push({ code: w.code, message });
}

/**
 * v0.2 `DraftBatch.codes`: the owner's own template codes (never document text) that compare()
 * needs for titles and kinds. Codes used by the drafts first, then rest/leave codes (to recognise
 * existing day markers), then the rest, up to the schema's 50 entries.
 */
export function codeSnapshot(template: RotaTemplate, shifts: DraftShift[]): NonNullable<DraftBatch['codes']> {
  const used = new Set(shifts.map((s) => s.code.value).filter((c): c is string => c !== null));
  const rank = (c: RotaTemplate['codes'][number]) => (used.has(c.code) ? 0 : c.kind !== 'shift' ? 1 : 2);
  return [...template.codes]
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 50)
    .map((c) => {
      // v0.3: with the code's aliases (the owner's own data, validated with the template).
      const aliases = (c.aliases ?? []).map((a) => a.trim()).filter(Boolean);
      return { code: c.code.trim(), label: c.label.trim().slice(0, 40), kind: c.kind, ...(aliases.length ? { aliases } : {}) };
    });
}

export interface ExtractDetails {
  batch: DraftBatch;
  /** The page the evidence boxes refer to (null for OCR input). */
  page: PageInfo | null;
  /** Legend/key entries found outside the staff rows (suggestions only; see legend.ts). */
  legend: LegendEntry[];
  /** How each reading scored (entries that need no answer), in the order they were tried. */
  passes: { pass: string; resolved: number; entries: number }[];
}

export async function extractDraftBatch(input: RotaInput, template: RotaTemplate, ctx: ExtractContext, opts: ExtractOptions): Promise<Result<DraftBatch>> {
  const r = await extractDetailed(input, template, ctx, opts);
  return r.ok ? ok(r.value.batch) : r;
}

/** Score of a batch: entries that can be imported without an answer; the user's row found. */
const quality = (b: DraftBatch) => b.shifts.filter((s) => !s.unresolved.length).length + (b.personRow.value !== null ? 0.5 : 0);

export async function extractDetailed(input: RotaInput, template: RotaTemplate, ctx: ExtractContext, opts: ExtractOptions): Promise<Result<ExtractDetails>> {
  if (!ctx || !uuidSchema.safeParse(ctx.calendarId).success) return err('invalid', 'Destination calendar is not valid.');
  if (!instantSchema.safeParse(ctx.now).success) return err('invalid', 'Import time is not valid.');
  const t = validateTemplate(template);
  if (!t.ok) return t;
  const source = await prepareSource(input, opts);
  if (!source.ok) return source;
  const batchId = opts.newId();
  let best: ExtractDetails | null = null;
  let lastError: Result<never> | null = null;
  const passes: ExtractDetails['passes'] = [];
  for (const attempt of source.value.attempts) {
    if (opts.signal?.aborted) return cancelled();
    const read = await attempt();
    if (!read.ok && read.error.reason === 'cancelled') return read;
    if (!read.ok) {
      lastError = read;
      continue;
    }
    const built = buildBatch(read.value.doc, read.value.kind, source.value.fingerprint, template, ctx, opts, batchId);
    if (!built.ok) {
      lastError = built;
      continue;
    }
    const b = built.value.batch;
    passes.push({ pass: read.value.page?.pass ?? input.kind, resolved: b.shifts.filter((s) => !s.unresolved.length).length, entries: b.shifts.length });
    if (!best || quality(b) > quality(best.batch)) best = { batch: b, page: read.value.page, legend: built.value.legend, passes };
    // Stop as soon as a reading finds the user's row with nothing left to answer.
    if (b.personRow.value !== null && b.shifts.length && b.shifts.every((s) => !s.unresolved.length)) break;
  }
  if (!best) return lastError ?? err('unknown', 'The rota could not be read.');
  best.passes = passes;
  return ok(best);
}

function buildBatch(doc: OcrDocument, pageKind: PageKind, fingerprint: string, template: RotaTemplate, ctx: ExtractContext, opts: ExtractOptions, batchId: string): Result<{ batch: DraftBatch; legend: LegendEntry[] }> {
  const thresholds = opts.thresholds ?? DEFAULT_THRESHOLDS;
  const warnings: RotaWarning[] = [];
  const today = localDateOf(ctx.now, template.zone);

  const words = toWords(doc);
  const layout = analyseLayout(words, { today, preferMDY: prefersMonthFirst(template.zone) });
  for (const w of layout.warnings) addWarning(warnings, w);

  // Person row per block.
  const found: { block: Block; row: TableRow; score: number; how: keyof typeof HOW_NOTE; index: number }[] = [];
  let ambiguous = 0;
  let incoherent = 0;
  layout.blocks.forEach((block, index) => {
    const res = findPersonRow(block.rows.map((row) => ({ row, label: row.label })), template.personAliases);
    if (res.kind === 'found') {
      // A row that swallowed fragments of other rows is not read at all (never guess whose cell is whose).
      if (rowIsCoherent(res.row)) found.push({ block, row: res.row, score: res.score, how: res.how, index });
      else incoherent++;
    }
    if (res.kind === 'ambiguous') ambiguous = Math.max(ambiguous, res.count);
  });
  if (incoherent) {
    addWarning(warnings, {
      code: 'other',
      message: 'Your row runs into neighbouring rows (the photo is probably at an angle), so it was not read. Take the photo straight on, or enter the shifts.',
    });
  }
  if (!found.length && layout.blocks.length && !incoherent) {
    addWarning(warnings, {
      code: 'person_not_found',
      message: ambiguous
        ? `${ambiguous} rows match your name equally well, so none was used. Add a more specific name to your template.`
        : 'Your row was not found. Check the names in your template match how your name appears on the rota.',
    });
  } else if (found.length && found.length < layout.blocks.length) {
    const missing = layout.blocks.map((_, i) => i).filter((i) => !found.some((f) => f.index === i));
    addWarning(warnings, { code: 'person_not_found', message: `Your row was not found in part ${missing.map((i) => i + 1).join(', ')} of the rota; those dates were skipped.` });
  }

  // Suspicious text anywhere is reported (never quoted, never acted on).
  const userLines = new Set<Line>(found.flatMap((f) => f.row.lines));
  let suspiciousElsewhere = 0;
  for (const line of layout.lines) if (!userLines.has(line) && looksSuspicious(lineText(line))) suspiciousElsewhere++;

  const shifts: DraftShift[] = [];
  let suspiciousMine = 0;
  let lowConfidence = 0;
  const unknownCodes = new Set<string>();
  let unknownUnquoted = 0;
  const covered: LocalDate[] = [];
  const seenDates = new Map<LocalDate, number>();
  let clockChange = 0;

  for (const f of found) {
    f.block.columns.forEach((col, ci) => {
      if (col.date) {
        covered.push(col.date);
        const prev = seenDates.get(col.date);
        if (prev !== undefined && prev !== f.index) addWarning(warnings, { code: 'ambiguous_date', message: `${formatHuman(col.date)} appears more than once in the rota. Check which entry is right.` });
        seenDates.set(col.date, f.index);
      }
      const cellWords = f.row.cells.get(ci) ?? [];
      const readings = interpretCell(cellWords, template, thresholds);
      if (readings.some((r) => r.suspicious)) suspiciousMine++;
      for (const r of readings) {
        const date: FieldEvidence<LocalDate> = { value: col.date, confidence: col.date ? Math.round(col.confidence * 1000) / 1000 : 0 };
        if (col.evidence) date.evidence = col.evidence;
        if (col.note) date.note = col.note;
        if (col.date) date.source = col.source ?? 'printed';
        if (r.kind === 'unknown' && !r.suspicious) {
          if (r.unknownCode) unknownCodes.add(r.unknownCode);
          else unknownUnquoted++;
        }
        for (const field of [date, r.code, r.start, r.end, r.breakMinutes] as FieldEvidence<unknown>[]) {
          if (field.value !== null && field.confidence < thresholds.low) lowConfidence++;
        }
        if (r.kind === 'shift' && col.date && r.start.value && r.end.value) {
          const s = resolveLocal(col.date, r.start.value, template.zone);
          const e = resolveLocal(r.endsNextDay ? addDays(col.date, 1) : col.date, r.end.value, template.zone);
          if (s.kind !== 'ok' || e.kind !== 'ok') clockChange++;
        }
        shifts.push({
          draftId: uuidFromSeed(`${batchId}:draft:${shifts.length}`),
          date,
          code: r.code,
          start: r.start,
          end: r.end,
          endsNextDay: r.endsNextDay,
          breakMinutes: r.breakMinutes,
          kind: r.kind,
          unresolved: unresolvedFields(r.kind, { date: date.value, code: r.code.value, start: r.start.value, end: r.end.value }),
        });
      }
    });
  }
  if (shifts.length > MAX_SHIFTS) return err('invalid', `The rota has more than ${MAX_SHIFTS} entries for you. Import it in smaller parts.`);

  if (suspiciousMine) {
    addWarning(warnings, {
      code: 'suspicious_text',
      message: `${suspiciousMine} cell${suspiciousMine > 1 ? 's' : ''} in your row contain${suspiciousMine > 1 ? '' : 's'} text that looks like an instruction. It was treated as data only; nothing was done with it.`,
    });
  }
  if (suspiciousElsewhere) {
    addWarning(warnings, {
      code: 'suspicious_text',
      message: `${suspiciousElsewhere} other line${suspiciousElsewhere > 1 ? 's' : ''} of the document contain${suspiciousElsewhere > 1 ? '' : 's'} text that looks like an instruction. It was ignored.`,
    });
  }
  const legend = findLegend(layout, userLines);
  if (unknownCodes.size) {
    addWarning(warnings, { code: 'unknown_code', message: `Not in your template: ${[...unknownCodes].map((c) => `"${c}"`).join(', ')}. Choose a code for those days or add it to your template.` });
    // The rota's own key may explain them: say so (the user decides; nothing is filled in).
    for (const c of unknownCodes) {
      const e = legend.find((x) => x.code && normaliseKey(x.code) === normaliseKey(c));
      if (!e) continue;
      const desc = [e.label, e.start && e.end ? `${e.start}–${e.end}` : null].filter(Boolean).join(' ');
      addWarning(warnings, { code: 'unknown_code', message: `The rota's key lists "${c}"${desc ? ` as ${evidenceText(desc, 60)}` : ''}. Add it to your template to read those days.` });
    }
  }
  if (unknownUnquoted) addWarning(warnings, { code: 'unknown_code', message: `${unknownUnquoted} entr${unknownUnquoted > 1 ? 'ies' : 'y'} in your row could not be matched to your template.` });
  if (lowConfidence) addWarning(warnings, { code: 'low_confidence', message: `${lowConfidence} value${lowConfidence > 1 ? 's were' : ' was'} hard to read. They are highlighted; check them against the source.` });
  if (clockChange) addWarning(warnings, { code: 'clock_change', message: `${clockChange} shift${clockChange > 1 ? 's start or end' : ' starts or ends'} during a clock change, so the exact time is unclear. Those shifts cannot be imported automatically.` });
  if (!words.length) addWarning(warnings, { code: 'other', message: 'No text was found in the rota.' });

  const first = found[0];
  const personRow: FieldEvidence<string> = first
    ? {
        value: evidenceText(first.row.label, 120),
        confidence: Math.round(first.score * Math.min(...first.row.labelWords.map((w) => w.conf)) * 1000) / 1000,
        evidence: { bbox: evidenceBox(first.row.labelWords), text: evidenceText(first.row.label) },
        note: HOW_NOTE[first.how],
        source: 'printed',
      }
    : { value: null, confidence: 0, note: 'Your row was not found.' };

  const sorted = [...new Set(covered)].sort();
  const batch: DraftBatch = {
    batchId,
    sourceFingerprint: fingerprint,
    templateId: template.id,
    ownerId: template.ownerId,
    calendarId: ctx.calendarId,
    personRow,
    dateRange: sorted.length ? { start: sorted[0]!, end: sorted[sorted.length - 1]! } : null,
    zone: template.zone,
    codes: codeSnapshot(template, shifts),
    // v0.3: the image every evidence box refers to (word boxes are in the read document's pixels).
    page: { width: pageSize(doc.width), height: pageSize(doc.height), kind: pageKind },
    coveredDates: sorted,
    shifts,
    warnings,
    createdAt: ctx.now,
  };
  const parsed = parseDraftBatch(batch);
  if (!parsed.ok) return parsed;
  return ok({ batch: parsed.value, legend });
}
