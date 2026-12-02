// extract(): rota input -> validated DraftBatch. Only the user's own row is read;
// other staff rows are used for nothing except layout and never leave this function.
import { err, instantSchema, ok, parseDraftBatch, uuidSchema } from '@synclife/contracts';
import type { CalendarId, DraftBatch, DraftShift, FieldEvidence, Instant, LocalDate, OcrDocument, Result, RotaInput, RotaTemplate, RotaWarning } from '@synclife/contracts';
import { interpretCell, unresolvedFields, DEFAULT_THRESHOLDS, type Thresholds } from './cells';
import { addDays, formatHuman, localDateOf, resolveLocal } from './dates';
import { fingerprintBytes, fingerprintOcr } from './fingerprint';
import { uuidFromSeed } from './ids';
import { analyseLayout, rowIsCoherent, type Block, type TableRow } from './layout';
import { isPdf, validateImage, validateOcrDocument, type OcrEngine } from './ocr';
import { findPersonRow } from './person';
import { prefersMonthFirst, validateTemplate } from './template';
import { evidenceText, looksSuspicious } from './text';
import { evidenceBox, lineText, toWords, type Line } from './words';

export interface ExtractOptions {
  ocrEngine?: OcrEngine;
  newId: () => string;
  thresholds?: Thresholds;
}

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

async function loadDocument(input: RotaInput, opts: ExtractOptions): Promise<Result<{ doc: OcrDocument; fingerprint: string }>> {
  if (typeof input !== 'object' || input === null || typeof (input as { kind?: unknown }).kind !== 'string') {
    return err('invalid', 'Unsupported rota input.');
  }
  switch (input.kind) {
    case 'pdf': {
      if (!(input.bytes instanceof Uint8Array) || input.bytes.length === 0 || !isPdf(input.bytes)) return err('invalid', 'The file is not a valid PDF.');
      return err('invalid', 'PDF rotas are not supported in v0.1. Use a screenshot or photo of the rota instead.');
    }
    case 'image': {
      if (!(input.bytes instanceof Uint8Array)) return err('invalid', 'The image is empty.');
      const checked = validateImage(input.bytes, String(input.mimeType ?? ''));
      if (!checked.ok) return checked;
      if (!opts.ocrEngine) return err('invalid', 'Reading rota images is not available in this build yet.');
      let recognised: Result<OcrDocument>;
      try {
        recognised = await opts.ocrEngine.recognize({ bytes: input.bytes, mimeType: checked.value });
      } catch {
        return err('unknown', 'Text recognition failed.');
      }
      if (!recognised.ok) return err(recognised.error.code === 'invalid' ? 'invalid' : 'unknown', 'Text recognition failed.');
      const doc = validateOcrDocument(recognised.value);
      if (!doc.ok) return err('unknown', 'Text recognition returned an unusable result.', doc.error.issues ? { issues: doc.error.issues } : {});
      return ok({ doc: doc.value, fingerprint: fingerprintBytes('image', input.bytes) });
    }
    case 'ocr': {
      const doc = validateOcrDocument(input.document);
      if (!doc.ok) return doc;
      return ok({ doc: doc.value, fingerprint: fingerprintOcr(doc.value) });
    }
    default:
      return err('invalid', 'Unsupported rota input.');
  }
}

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
    .map((c) => ({ code: c.code.trim(), label: c.label.trim().slice(0, 40), kind: c.kind }));
}

export async function extractDraftBatch(input: RotaInput, template: RotaTemplate, ctx: ExtractContext, opts: ExtractOptions): Promise<Result<DraftBatch>> {
  if (!ctx || !uuidSchema.safeParse(ctx.calendarId).success) return err('invalid', 'Destination calendar is not valid.');
  if (!instantSchema.safeParse(ctx.now).success) return err('invalid', 'Import time is not valid.');
  const t = validateTemplate(template);
  if (!t.ok) return t;
  const loaded = await loadDocument(input, opts);
  if (!loaded.ok) return loaded;
  const { doc, fingerprint } = loaded.value;
  const thresholds = opts.thresholds ?? DEFAULT_THRESHOLDS;
  const batchId = opts.newId();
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
  if (unknownCodes.size) {
    addWarning(warnings, { code: 'unknown_code', message: `Not in your template: ${[...unknownCodes].map((c) => `"${c}"`).join(', ')}. Choose a code for those days or add it to your template.` });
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
    coveredDates: sorted,
    shifts,
    warnings,
    createdAt: ctx.now,
  };
  return parseDraftBatch(batch);
}
