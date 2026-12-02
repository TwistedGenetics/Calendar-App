// Learning from a confirmed import. After the user has reviewed, corrected and approved
// an import, their answers tell us how *their* employer prints *their* rota: how their
// name appears, what an unfamiliar code meant, and the times they keep correcting. These
// become suggestions for the user's own template (never shared, never applied without
// the user's confirmation). Only the user's own row is ever used; nothing is learnt from
// unconfirmed recognition.
import type { DraftBatch, DraftShift, RotaTemplate } from '@synclife/contracts';
import type { TemplateSuggestion } from './legend';
import { cleanText, looksSuspicious, normaliseKey } from './text';
import { MAX_ALIASES, MAX_ALIAS_LENGTH } from './template';

const keyOf = (s: string) => normaliseKey(s).replace(/ /g, '');
const BY_USER = 'Entered by you.';
/** v0.3: FieldEvidence.source; the note is kept for batches revised before v0.3. */
const byUser = (f: { source?: string; note?: string }) => f.source === 'user' || f.note === BY_USER;

export interface LearnInput {
  template: RotaTemplate;
  /** The batch as extracted (before the user's answers). */
  extracted: DraftBatch;
  /** The same batch after the user's answers (reviseDraft), as approved. */
  confirmed: DraftBatch;
  /** Draft IDs the user left out of the import (not learnt from). */
  excluded?: string[];
}

/**
 * Suggestions for the user's template from a confirmed import:
 *  - add-alias: the user's row label as printed, when it matched only loosely (OCR-tolerant,
 *    initials or a near match);
 *  - add-code-alias: a printed code the user mapped to one of their codes every time it appeared
 *    becomes an alias of that code (v0.3 ShiftCodeDef.aliases; events keep the code itself);
 *  - update-code: times the user entered for a code at least twice, identically, that differ
 *    from the template.
 */
export function learnFromConfirmedImport(input: LearnInput): TemplateSuggestion[] {
  const { template, extracted, confirmed } = input;
  if (extracted.batchId !== confirmed.batchId || extracted.templateId !== template.id || extracted.ownerId !== template.ownerId) return [];
  const out: TemplateSuggestion[] = [];
  const excluded = new Set(input.excluded ?? []);

  // 1. How the user's name is printed.
  const label = confirmed.personRow.value ? cleanText(confirmed.personRow.value).slice(0, 80) : '';
  const loose = confirmed.personRow.note && !/^Matched a name in your template\.$/.test(confirmed.personRow.note);
  if (label && loose && !looksSuspicious(label) && !template.personAliases.some((a) => keyOf(a) === keyOf(label))) {
    const evidence = confirmed.personRow.evidence;
    out.push({ type: 'add-alias', alias: label, reason: `Your row was printed as "${label}".`, ...(evidence ? { evidence } : {}) });
  }

  // 2. Printed codes the user mapped to their own codes.
  const before = new Map(extracted.shifts.map((s) => [s.draftId, s]));
  const mapped = new Map<string, Set<string>>();
  const firstEvidence = new Map<string, DraftShift['code']['evidence']>();
  for (const s of confirmed.shifts) {
    if (excluded.has(s.draftId) || !byUser(s.code) || s.code.value === null) continue;
    const old = before.get(s.draftId);
    const printed = old?.code.value === null ? old.code.evidence?.text : undefined;
    if (!printed || !/^[A-Za-z0-9/]{1,8}$/.test(printed)) continue;
    const k = keyOf(printed);
    if (!k || template.codes.some((c) => keyOf(c.code) === k || (c.aliases ?? []).some((a) => keyOf(a) === k))) continue;
    mapped.set(printed, new Set([...(mapped.get(printed) ?? []), s.code.value]));
    if (!firstEvidence.has(printed)) firstEvidence.set(printed, old!.code.evidence);
  }
  for (const [printed, targets] of mapped) {
    if (targets.size !== 1) continue; // the same mark meant different things: nothing to learn
    const target = template.codes.find((c) => keyOf(c.code) === keyOf([...targets][0]!));
    if (!target || printed.length > MAX_ALIAS_LENGTH || (target.aliases ?? []).length >= MAX_ALIASES) continue;
    const evidence = firstEvidence.get(printed);
    out.push({ type: 'add-code-alias', code: target.code, alias: printed, reason: `You chose ${target.code} (${target.label}) for "${printed}" on this rota.`, ...(evidence ? { evidence } : {}) });
  }

  // 3. Times the user keeps entering for a code.
  const times = new Map<string, Map<string, number>>();
  for (const s of confirmed.shifts) {
    if (excluded.has(s.draftId) || s.kind !== 'shift' || !s.code.value || !s.start.value || !s.end.value) continue;
    if (!byUser(s.start) || !byUser(s.end)) continue;
    const k = `${s.start.value}-${s.end.value}`;
    const m = times.get(s.code.value) ?? new Map<string, number>();
    m.set(k, (m.get(k) ?? 0) + 1);
    times.set(s.code.value, m);
  }
  for (const [code, counts] of times) {
    if (counts.size !== 1) continue;
    const [[range, n]] = [...counts.entries()] as [[string, number]];
    const def = template.codes.find((c) => keyOf(c.code) === keyOf(code));
    if (!def || n < 2) continue;
    const [start, end] = range.split('-') as [string, string];
    if (def.start === start && def.end === end) continue;
    out.push({ type: 'update-code', code: def.code, changes: { start, end }, reason: `You entered ${start}–${end} for ${def.code} ${n} times.` });
  }
  return out;
}
