// ISS-062: the ground-truth file the owner writes for their own rota documents (kept in the
// git-ignored acceptance/private/ folder, never committed or uploaded). Validated strictly;
// error messages name the field, never echo the file's content.
import { isValidLocalDate, isValidZone, localTimeSchema } from '@synclife/contracts';
import type { LocalDate, RotaTemplate, ShiftCodeDef } from '@synclife/contracts';
import { fixtureId } from '@synclife/contracts/fixtures';
import type { ExpectedShift } from '../fixtures/rotas';
import { validateTemplate } from '../src/index';

export const TRUTH_FORMAT = 'synclife.rota-acceptance';

export interface TruthEntry {
  date: LocalDate;
  /** One of the template's codes (or aliases). */
  code: string;
  /** Times as the import should produce them; omit to expect the template's times for the code. */
  start?: string;
  end?: string;
}

export interface TruthDocument {
  /** File name inside the acceptance folder (PNG, JPEG, WebP, TIFF or PDF). */
  file: string;
  /** Every day of the owner's row that has an entry (blank days are left out). */
  entries: TruthEntry[];
}

export interface AcceptanceTruth {
  format: typeof TRUTH_FORMAT;
  version: 1;
  /** The day the rota would be imported (year inference uses it). Default: today. */
  importedOn?: LocalDate;
  template: { personAliases: string[]; zone: string; codes: ShiftCodeDef[] };
  /** Colleagues' names as printed, used only to check that none appears in the output. Never printed. */
  otherNames?: string[];
  documents: TruthDocument[];
}

export interface PreparedTruth {
  truth: AcceptanceTruth;
  template: RotaTemplate;
  /** Expected DraftShift values per document, in the benchmark's ground-truth shape. */
  expected: ExpectedShift[][];
}

type Issues = string[];
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const SAFE_FILE = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,120}$/;

/** Parses and checks a truth file. On failure, the issues say where (never what the file contains). */
export function parseTruth(json: string): { ok: true; value: PreparedTruth } | { ok: false; issues: Issues } {
  const issues: Issues = [];
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { ok: false, issues: ['The truth file is not valid JSON.'] };
  }
  if (!isObject(raw)) return { ok: false, issues: ['The truth file must be a JSON object.'] };
  if (raw.format !== TRUTH_FORMAT || raw.version !== 1) issues.push(`"format" must be "${TRUTH_FORMAT}" and "version" 1.`);
  if (raw.importedOn !== undefined && (typeof raw.importedOn !== 'string' || !isValidLocalDate(raw.importedOn))) issues.push('"importedOn" must be a date (YYYY-MM-DD).');
  const t = raw.template;
  let template: RotaTemplate | null = null;
  if (!isObject(t)) issues.push('"template" is missing.');
  else {
    const candidate = { id: fixtureId(0xacce), ownerId: fixtureId(0xacc0), name: 'Acceptance', shared: false, personAliases: t.personAliases, zone: t.zone, codes: t.codes } as RotaTemplate;
    if (typeof t.zone !== 'string' || !isValidZone(t.zone)) issues.push('"template.zone" must be an IANA time zone such as "Europe/London".');
    const v = validateTemplate(candidate);
    if (!v.ok) for (const i of v.error.issues ?? []) issues.push(`"template.${i.path}": ${i.message}.`);
    else template = v.value;
  }
  if (raw.otherNames !== undefined && (!Array.isArray(raw.otherNames) || !raw.otherNames.every((n) => typeof n === 'string' && n.trim().length >= 2))) {
    issues.push('"otherNames" must be a list of names (at least 2 characters each).');
  }
  const expected: ExpectedShift[][] = [];
  if (!Array.isArray(raw.documents) || raw.documents.length === 0) issues.push('"documents" must list at least one document.');
  else {
    const files = new Set<string>();
    raw.documents.forEach((d, i) => {
      const where = `"documents[${i}]"`;
      if (!isObject(d)) return void issues.push(`${where} must be an object.`);
      if (typeof d.file !== 'string' || !SAFE_FILE.test(d.file) || d.file.includes('..')) issues.push(`${where}.file must be a plain file name in the acceptance folder.`);
      else if (files.has(d.file)) issues.push(`${where}.file is listed twice.`);
      else files.add(d.file);
      if (!Array.isArray(d.entries)) return void issues.push(`${where}.entries must be a list.`);
      const out: ExpectedShift[] = [];
      d.entries.forEach((e, j) => {
        const at = `${where}.entries[${j}]`;
        if (!isObject(e)) return void issues.push(`${at} must be an object.`);
        if (typeof e.date !== 'string' || !isValidLocalDate(e.date)) issues.push(`${at}.date must be YYYY-MM-DD.`);
        for (const k of ['start', 'end'] as const) if (e[k] !== undefined && (typeof e[k] !== 'string' || !localTimeSchema.safeParse(e[k]).success)) issues.push(`${at}.${k} must be HH:mm.`);
        const def = template && typeof e.code === 'string' ? findCode(template, e.code) : undefined;
        if (!def) return void issues.push(`${at}.code must be one of the template's codes.`);
        const start = def.kind === 'shift' ? ((e.start as string | undefined) ?? def.start ?? null) : null;
        const end = def.kind === 'shift' ? ((e.end as string | undefined) ?? def.end ?? null) : null;
        out.push({ date: e.date as LocalDate, kind: def.kind, code: def.code, start, end, endsNextDay: !!(start && end && end <= start) });
      });
      expected.push(out.sort((a, b) => a.date.localeCompare(b.date)));
    });
  }
  if (issues.length || !template) return { ok: false, issues: issues.length ? issues : ['The truth file is not valid.'] };
  return { ok: true, value: { truth: raw as unknown as AcceptanceTruth, template, expected } };
}

const key = (s: string) => s.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
function findCode(template: RotaTemplate, code: string): ShiftCodeDef | undefined {
  return template.codes.find((c) => key(c.code) === key(code)) ?? template.codes.find((c) => (c.aliases ?? []).some((a) => key(a) === key(code)));
}
