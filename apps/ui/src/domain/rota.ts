// Rota review PRESENTATION on top of the real @synclife/rota-import pipeline.
// The pipeline does the work: extract() reads the document into a DraftBatch with
// per-field evidence and confidence, reviseDraft() applies the user's answers,
// compare() proposes additions / updates / duplicates / possible cancellations, and
// approve() writes ONE atomic batch with a revision-aware inverse for undo.
// This module only turns those contract records into the review rows the approved
// Review Shifts screen shows, and adds rota day markers (below). Rules kept from the
// specification: unknown fields stay unknown and block import, shifts missing from
// the new rota are only removed by explicit choice, and the destination is always
// the importing user's own work calendar.
//
// Rest-day markers (contract v0.2 kind `rest`, proposal ui-004): rota-import
// compare() now proposes them itself (additions for OFF/leave entries, updates when
// a shift replaces a marker), and approve() writes them in its one atomic batch.
// `planRestMarkers` only adds what a proposal does not cover (a v0.1 batch, or an
// older adapter), so the same marker is never written twice; with today's package it
// plans nothing. A rest day the user keeps a shift on is excluded (approvalDecisions).
//
// All-day leave (rota-004): the owner may confirm, row by row, that a leave day replaces
// their shifts (event field `leaveCoversWork`). Off by default and never inferred; it goes
// into the same atomic batch through RotaApprovalDecisions.leaveCoversWork. Leave the
// calendar already marks so is shown as such (the import never clears it).
import type {
  BatchOperation,
  CalendarEvent,
  DraftBatch,
  DraftShift,
  EventDraft,
  FieldEvidence,
  ImportProposal,
  LocalDate,
  RotaTemplate,
} from '@synclife/contracts';
import type { RotaApprovalDecisions } from '@synclife/rota-import';
import { parseDateKey } from './dates';
import { addLocalDays } from './zoned';

export type Confidence = 'high' | 'medium' | 'low';

/** Recogniser confidence at or above this is shown as certain; below DEFAULT low (0.6) as needing an answer. */
export const HIGH_CONFIDENCE = 0.9;
export const LOW_CONFIDENCE = 0.6;

export interface Field<T> {
  value: T;
  confidence: Confidence;
  /** Recogniser confidence as a percentage, when the value needs checking (shown to the user). */
  percent?: number;
  /** Why the value needs attention - shown next to the field. */
  note?: string;
}

export type RowStatus = 'new' | 'changed' | 'duplicate' | 'cancelled' | 'off' | 'leave';

export interface RotaRow {
  /** DraftShift.draftId. */
  id: string;
  /** Local date (midnight) of the entry; null when the rota's date could not be read. */
  date: Date | null;
  /** Index in the batch (for highlighting the column on the sample thumbnail). */
  column: number;
  code: Field<string | null>;
  /** Minutes after midnight. */
  start: Field<number | null>;
  end: Field<number | null>;
  breakMinutes: Field<number | null>;
  kind: DraftShift['kind'];
  /** For shifts missing from the new rota: the user must choose explicitly. */
  decision: 'keep' | 'remove' | null;
  include: boolean;
}

export interface ReviewRow extends RotaRow {
  status: RowStatus;
  issues: string[];
  /** Existing shifts on this date that the new rota does not list (possible cancellations). */
  cancellations: CalendarEvent[];
  /** Existing rest/leave markers this entry replaces. */
  replacesMarkers: CalendarEvent[];
  /**
   * rota-004, all-day leave this import writes: does it replace the owner's shifts that day?
   * The owner's choice (false by default); 'already' when the calendar's leave says so; null
   * for every other row.
   */
  coversWork: boolean | 'already' | null;
}

export interface RowChoices {
  /** Draft IDs the user unticked. */
  excluded: Set<string>;
  /** Keep / remove answers for possible cancellations, by draft ID. */
  decisions: Map<string, 'keep' | 'remove'>;
  /** rota-004: draft IDs of leave the owner confirmed replaces their shifts that day. */
  coversWork?: Set<string>;
}

export const emptyChoices = (): RowChoices => ({ excluded: new Set(), decisions: new Map(), coversWork: new Set() });

const isAllDayLeave = (e: { kind: string; timing: string }) => e.kind === 'leave' && e.timing === 'all-day';

/**
 * All-day leave the import writes, as rota-import's approve() accepts it in leaveCoversWork
 * (additions, updates and duplicates of all-day leave), by draft ID: true when the calendar's
 * leave already replaces work.
 */
export function leaveDecisionRows(proposal: ImportProposal): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const a of proposal.additions) if (isAllDayLeave(a.draft)) out.set(a.draftId, false);
  for (const u of proposal.updates) if (isAllDayLeave(u.proposed.draft)) out.set(u.proposed.draftId, u.existing.leaveCoversWork === true);
  for (const x of proposal.duplicates) if (isAllDayLeave(x.existing)) out.set(x.draftId, x.existing.leaveCoversWork === true);
  return out;
}

export const CONFIDENCE_LABEL: Record<Confidence, string> = {
  high: 'High confidence',
  medium: 'Check this',
  low: 'Needs your answer',
};

/** Pipeline notes that only say where a value came from; they are not problems to show. */
const INFORMATIONAL = [/^Printed on the rota\.?$/i, /^From your template( for [^.]+)?\.?$/i, /^Entered by you\.?$/i, /^No break on the rota or in your template\.?$/i];

/** The parts of a pipeline note that ask the user to check or answer something. */
export function problemNote(note: string | undefined): string | undefined {
  if (!note) return undefined;
  const sentences = note.match(/[^.!?]+[.!?]?/g)?.map((s) => s.trim()).filter(Boolean) ?? [];
  const kept = sentences.filter((s) => !INFORMATIONAL.some((re) => re.test(s)));
  return kept.length ? kept.join(' ') : undefined;
}

export function minutesOf(time: string | null): number | null {
  if (!time) return null;
  const m = /^(\d{2}):(\d{2})$/.exec(time);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * v0.3 FieldEvidence.source (ui-006): where a value came from, so the UI never parses `note`.
 * Batches made before rota-import adopted v0.3 carry no `source`; only for those is the
 * provenance note still read. Remove the fallback once every producer sets `source`.
 */
export function fromTemplate(f: FieldEvidence<unknown>): boolean {
  if (f.source !== undefined) return f.source === 'template';
  return /From your template/i.test(f.note ?? '');
}

function toField<T, U>(f: FieldEvidence<T>, map: (v: T) => U | null): Field<U | null> {
  const value = f.value === null ? null : map(f.value);
  const confidence: Confidence = value === null || f.confidence < LOW_CONFIDENCE ? 'low' : f.confidence < HIGH_CONFIDENCE ? 'medium' : 'high';
  const out: Field<U | null> = { value, confidence };
  if (confidence === 'medium') out.percent = Math.round(f.confidence * 100);
  const note = problemNote(f.note);
  if (note && confidence !== 'high') out.note = note;
  return out;
}

const norm = (code: string | null | undefined) => (code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const eventDate = (e: CalendarEvent): LocalDate => (e.timing === 'all-day' ? e.startDate : e.start.slice(0, 10));

/** Local date of a timed event in its zone (UTC slicing is wrong near midnight). */
function localDate(e: CalendarEvent): LocalDate {
  if (e.timing === 'all-day') return e.startDate;
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: e.zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(e.start));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}` || eventDate(e);
}

/** All-day rest or leave markers ("Sam – OFF") in the destination calendar. */
export function isDayMarker(e: CalendarEvent, calendarId: string): boolean {
  return !e.deletedAt && e.calendarId === calendarId && e.timing === 'all-day' && !!e.shiftCode && (e.kind === 'rest' || e.kind === 'leave' || e.kind === 'other');
}

function markersOn(existing: CalendarEvent[], calendarId: string, date: LocalDate | null, code?: string): CalendarEvent[] {
  if (!date) return [];
  return existing.filter((e) => isDayMarker(e, calendarId) && e.timing === 'all-day' && e.startDate <= date && date < e.endDate && (code === undefined || norm(e.shiftCode) === norm(code)));
}

/** Review rows for a batch and its proposal, with the user's current choices applied. */
export function reviewRows(batch: DraftBatch, proposal: ImportProposal, existing: CalendarEvent[], choices: RowChoices): ReviewRow[] {
  const added = new Set(proposal.additions.map((a) => a.draftId));
  const updated = new Set(proposal.updates.map((u) => u.proposed.draftId));
  const duplicate = new Set(proposal.duplicates.map((d) => d.draftId));
  const unresolved = new Set(proposal.unresolvedDraftIds);
  const leave = leaveDecisionRows(proposal);
  const cancellationsOn = (date: LocalDate | null) => (date ? proposal.possibleCancellations.filter((c) => localDate(c.existing) === date).map((c) => c.existing) : []);
  return batch.shifts.map((s, column) => {
    const date = s.date.value;
    const code = norm(s.code.value);
    const row: RotaRow = {
      id: s.draftId,
      date: date ? parseDateKey(date) : null,
      column,
      code: toField(s.code, (v) => v),
      start: toField(s.start, minutesOf),
      end: toField(s.end, minutesOf),
      breakMinutes: toField(s.breakMinutes, (v) => v),
      kind: s.kind,
      decision: choices.decisions.get(s.draftId) ?? null,
      include: !choices.excluded.has(s.draftId),
    };
    // Template breaks are certain enough; they never make a row amber on their own.
    if (row.breakMinutes.value !== null && row.breakMinutes.confidence !== 'low') row.breakMinutes = { value: row.breakMinutes.value, confidence: 'high' };
    // Times taken from the template are only as uncertain as the code: the code row carries it.
    for (const k of ['start', 'end'] as const) {
      if (fromTemplate(s[k]) && row[k].value !== null && row[k].confidence === 'medium') row[k] = { value: row[k].value, confidence: 'high' };
    }
    if (row.code.confidence === 'medium' && !row.code.note) row.code = { ...row.code, note: `Hard to read (${row.code.percent}% confidence). Check the code against the rota.` };
    let status: RowStatus;
    let cancellations: CalendarEvent[] = [];
    let replacesMarkers: CalendarEvent[] = [];
    if (s.kind === 'off') {
      cancellations = cancellationsOn(date);
      status = cancellations.length ? 'cancelled' : markersOn(existing, batch.calendarId, date, s.code.value ?? undefined).length ? 'duplicate' : 'off';
    } else if (duplicate.has(s.draftId)) {
      status = 'duplicate';
    } else if (updated.has(s.draftId)) {
      status = 'changed';
    } else if (s.kind === 'leave') {
      replacesMarkers = markersOn(existing, batch.calendarId, date).filter((m) => norm(m.shiftCode) !== code);
      status = 'leave';
    } else {
      // A shift on a day published as OFF replaces that marker ("Changed"); otherwise it is new.
      replacesMarkers = markersOn(existing, batch.calendarId, date);
      const hasShift = existing.some((e) => !e.deletedAt && e.calendarId === batch.calendarId && e.kind === 'shift' && localDate(e) === date);
      status = replacesMarkers.length || (unresolved.has(s.draftId) && hasShift) ? 'changed' : 'new';
      if (!added.has(s.draftId) && !unresolved.has(s.draftId)) replacesMarkers = [];
    }
    const coversWork = !leave.has(s.draftId) ? null : leave.get(s.draftId) ? ('already' as const) : !!choices.coversWork?.has(s.draftId);
    const review: ReviewRow = { ...row, status, issues: [], cancellations, replacesMarkers, coversWork };
    review.issues = rowIssues(review, unresolved.has(s.draftId), s, proposal);
    return review;
  });
}

/** Problems that block import for this row, in plain language. */
export function rowIssues(row: ReviewRow, unresolved: boolean, draft: DraftShift, proposal: ImportProposal): string[] {
  if (!row.include) return [];
  const issues: string[] = [];
  if (row.status === 'cancelled' && row.decision === null) {
    issues.push('Not on the new rota: choose keep or remove.');
    return issues;
  }
  if (draft.unresolved.includes('date')) issues.push('Date missing.');
  if (draft.unresolved.includes('code') || row.code.value === null) issues.push('Shift code missing.');
  if (row.kind === 'shift') {
    if (draft.unresolved.includes('start')) issues.push('Start time missing.');
    if (draft.unresolved.includes('end')) issues.push('End time missing.');
    if (row.start.value !== null && row.end.value !== null && row.start.value === row.end.value) issues.push('End must follow start.');
  }
  if (unresolved && issues.length === 0) {
    const reasons = proposal.unresolvedReasons?.[draft.draftId] ?? [];
    issues.push(reasons.some((r) => r === 'dst_gap' || r === 'dst_overlap') ? 'Starts or ends during a clock change: enter the times.' : 'Check this entry against the rota.');
  }
  return issues;
}

/** Confidence percentage of an uncertain (but readable) time the user should check, or null. */
export function uncertainTime(row: RotaRow): number | null {
  if (!row.include || row.kind !== 'shift') return null;
  const field = [row.start, row.end].find((f) => f.confidence === 'medium' && f.value !== null);
  return field ? (field.percent ?? 0) : null;
}

/** The user's explicit decisions in the contract's terms (plus rota-004's leaveCoversWork). */
export function approvalDecisions(rows: ReviewRow[], proposal: ImportProposal): RotaApprovalDecisions {
  const listed = new Set([...proposal.additions.map((a) => a.draftId), ...proposal.updates.map((u) => u.proposed.draftId), ...proposal.duplicates.map((d) => d.draftId), ...proposal.unresolvedDraftIds]);
  // An OFF entry over an existing shift the user keeps writes no rest-day marker.
  const keptOverShift = (r: ReviewRow) => r.include && r.kind === 'off' && r.status === 'cancelled' && r.decision !== 'remove';
  // Only leave the owner confirmed here; absent means "not written" (an earlier confirmation stays).
  const covers = rows.filter((r) => r.include && r.coversWork === true).map((r) => r.id);
  return {
    excluded: rows.filter((r) => (!r.include || keptOverShift(r)) && listed.has(r.id)).map((r) => r.id),
    removeCancelled: rows.filter((r) => r.include && r.status === 'cancelled' && r.decision === 'remove').flatMap((r) => r.cancellations.map((e) => e.id)),
    ...(covers.length ? { leaveCoversWork: covers } : {}),
  };
}

export interface MarkerPlan {
  creates: EventDraft[];
  /** Existing markers replaced by a shift or leave on the same day. */
  deletes: CalendarEvent[];
}

/**
 * Rest-day markers for included OFF entries, and markers a new shift replaces, that
 * the proposal does not already write (see header).
 */
export function planRestMarkers(batch: DraftBatch, rows: ReviewRow[], template: RotaTemplate, newId: () => string, proposal: ImportProposal): MarkerPlan {
  const creates: EventDraft[] = [];
  const deletes = new Map<string, CalendarEvent>();
  const proposed = new Set([...proposal.additions.map((a) => a.draftId), ...proposal.updates.map((u) => u.proposed.draftId), ...proposal.duplicates.map((d) => d.draftId)]);
  const handled = new Set([...proposal.updates.map((u) => u.existing.id), ...proposal.duplicates.map((d) => d.existing.id)]);
  for (const row of rows) {
    if (!row.include || !row.date) continue;
    const draft = batch.shifts.find((s) => s.draftId === row.id);
    const date = draft?.date.value;
    if (!draft || !date) continue;
    if (row.kind === 'off' && (row.status === 'off' || (row.status === 'cancelled' && row.decision === 'remove'))) {
      if (proposed.has(row.id)) continue;
      const def = template.codes.find((c) => norm(c.code) === norm(draft.code.value));
      if (!def) continue;
      creates.push({
        id: newId(),
        calendarId: batch.calendarId,
        title: def.label,
        kind: 'rest',
        timing: 'all-day',
        startDate: date,
        endDate: addLocalDays(date, 1),
        zone: batch.zone ?? template.zone,
        shiftCode: def.code,
        source: { type: 'rota-import', importBatchId: batch.batchId, sourceFingerprint: batch.sourceFingerprint },
      });
    } else if ((row.status === 'new' || row.status === 'changed' || row.status === 'leave') && row.issues.length === 0) {
      for (const m of row.replacesMarkers) if (!handled.has(m.id)) deletes.set(m.id, m);
    }
  }
  return { creates, deletes: [...deletes.values()] };
}

export function markerOperations(plan: MarkerPlan): BatchOperation[] {
  return [...plan.creates.map((draft): BatchOperation => ({ op: 'create', draft })), ...plan.deletes.map((e): BatchOperation => ({ op: 'delete', id: e.id, expectedRevision: e.revision }))];
}

export interface ImportCounts {
  /** Everything new in the calendar: shifts, leave days and rest-day markers. */
  added: number;
  addedShifts: number;
  leave: number;
  restDays: number;
  changed: number;
  removed: number;
  duplicates: number;
  /** Rows that write nothing (duplicates, excluded, kept or not yet answered). */
  skipped: number;
  /** rota-004: leave days the owner confirmed replace their shifts. */
  coversWork: number;
  /** Of those, leave already in the calendar: only the confirmation is written (counted in `changed`). */
  coversWorkOnly: number;
}

/** What approving would write, from the proposal and the user's choices (markers: one per included rest day). */
export function importCounts(rows: ReviewRow[], proposal: ImportProposal): ImportCounts {
  const addedIds = new Set(proposal.additions.map((a) => a.draftId));
  const updatedIds = new Set(proposal.updates.map((u) => u.proposed.draftId));
  const inc = rows.filter((r) => r.include);
  const addedShifts = inc.filter((r) => r.status === 'new' && addedIds.has(r.id)).length;
  const leave = inc.filter((r) => r.status === 'leave' && addedIds.has(r.id)).length;
  const restDays = inc.filter((r) => r.status === 'off').length;
  const changed = inc.filter((r) => r.status === 'changed' && (addedIds.has(r.id) || updatedIds.has(r.id))).length;
  const removed = inc.filter((r) => r.status === 'cancelled' && r.decision === 'remove').length;
  const coversWork = inc.filter((r) => r.coversWork === true).length;
  // Confirming leave already in the calendar changes that event (one field), so it is not "unchanged".
  const coversWorkOnly = inc.filter((r) => r.coversWork === true && r.status === 'duplicate').length;
  const duplicates = inc.filter((r) => r.status === 'duplicate').length - coversWorkOnly;
  const added = addedShifts + leave + restDays;
  const changedAll = changed + coversWorkOnly;
  return { added, addedShifts, leave, restDays, changed: changedAll, removed, duplicates, skipped: rows.length - added - changedAll - removed, coversWork, coversWorkOnly };
}

/** Plain-language summary under the review list. */
export function summaryText(counts: ImportCounts): string {
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const parts: string[] = [];
  if (counts.addedShifts) parts.push(`add ${plural(counts.addedShifts, 'shift')}`);
  if (counts.restDays) parts.push(`mark ${plural(counts.restDays, 'rest day')}`);
  if (counts.leave) parts.push(`add ${plural(counts.leave, 'leave day')}`);
  const shiftsChanged = counts.changed - (counts.coversWorkOnly ?? 0);
  if (shiftsChanged) parts.push(`change ${plural(shiftsChanged, 'shift')}`);
  if (counts.removed) parts.push(`remove ${plural(counts.removed, 'shift')}`);
  const sentences = parts.length ? [`This will ${parts.join(', ')}.`] : [];
  if (counts.coversWork) sentences.push(`${plural(counts.coversWork, 'leave day')} will replace your shifts.`);
  if (!sentences.length) sentences.push('Nothing will change.');
  if (counts.duplicates) sentences.push(`${plural(counts.duplicates, 'shift is', 'shifts are')} already in your calendar.`);
  return sentences.join(' ');
}
