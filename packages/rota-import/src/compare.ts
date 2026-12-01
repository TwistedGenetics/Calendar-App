// compare(): DraftBatch + existing events -> ImportProposal. Pure. Nothing is ever
// removed here: existing shifts missing from the new rota are only *proposed* as
// possible cancellations, and the user decides each one in approve().
import { parseEventDraft } from '@synclife/contracts';
import type { CalendarEvent, DraftBatch, DraftShift, EventDraft, ImportProposal, LocalDate, ProposedShift, RotaTemplate } from '@synclife/contracts';
import { addDays, localDateOf, resolveLocal } from './dates';
import { uuidFromSeed } from './ids';
import { normaliseKey } from './text';

const normCode = (code: string | undefined | null) => (code ? normaliseKey(code).replace(/ /g, '') : '');

/** Event ID for a draft added by this batch: deterministic so retried approvals are idempotent. */
export const eventIdFor = (batchId: string, draftId: string) => uuidFromSeed(`${batchId}:event:${draftId}`);

/** Events the rota can speak for: single shifts and leave in the destination calendar. */
export function isRotaRelevant(e: CalendarEvent, calendarId: string): boolean {
  if (e.calendarId !== calendarId || e.deletedAt) return false;
  if (e.recurrence || e.recurrenceOf) return false; // series are out of scope for v0.1 (never touched)
  return e.kind === 'shift' || e.kind === 'leave' || e.source?.type === 'rota-import';
}

function eventDate(e: CalendarEvent): LocalDate {
  return e.timing === 'timed' ? localDateOf(e.start, e.zone) : e.startDate;
}

const isMultiDay = (e: CalendarEvent) => e.timing === 'all-day' && addDays(e.startDate, 1) < e.endDate;

function toEventDraft(batch: DraftBatch, s: DraftShift, template: RotaTemplate): EventDraft | null {
  const date = s.date.value;
  const code = s.code.value;
  if (!date || !code || s.unresolved.length) return null;
  const def = template.codes.find((c) => normCode(c.code) === normCode(code));
  if (!def || def.kind !== s.kind) return null;
  const base = {
    id: eventIdFor(batch.batchId, s.draftId),
    calendarId: batch.calendarId,
    title: def.label.trim().slice(0, 200) || def.code,
    shiftCode: def.code.trim(),
    zone: template.zone,
    source: { type: 'rota-import' as const, importBatchId: batch.batchId, sourceFingerprint: batch.sourceFingerprint },
  };
  let draft: EventDraft;
  if (s.kind === 'leave') {
    draft = { ...base, kind: 'leave', timing: 'all-day', startDate: date, endDate: addDays(date, 1) };
  } else if (s.kind === 'shift') {
    if (!s.start.value || !s.end.value) return null;
    const start = resolveLocal(date, s.start.value, template.zone);
    const end = resolveLocal(s.endsNextDay ? addDays(date, 1) : date, s.end.value, template.zone);
    if (start.kind !== 'ok' || end.kind !== 'ok') return null; // DST gap/overlap: needs a human decision
    draft = { ...base, kind: 'shift', timing: 'timed', start: start.instant, end: end.instant };
    if (s.breakMinutes.value !== null) draft.breakMinutes = s.breakMinutes.value;
  } else {
    return null;
  }
  const checked = parseEventDraft(draft);
  return checked.ok ? checked.value : null;
}

function sameIdentity(e: CalendarEvent, d: EventDraft, date: LocalDate): boolean {
  if (e.shiftCode && normCode(e.shiftCode) !== normCode(d.shiftCode)) return false;
  if (d.timing === 'timed') return e.timing === 'timed' && Date.parse(e.start) === Date.parse(d.start) && Date.parse(e.end) === Date.parse(d.end);
  return e.timing === 'all-day' && e.kind === 'leave' && e.startDate <= date && date < e.endDate;
}

export function compareBatch(batch: DraftBatch, existing: CalendarEvent[], template: RotaTemplate | undefined): ImportProposal {
  const proposal: ImportProposal = {
    batchId: batch.batchId,
    calendarId: batch.calendarId,
    additions: [],
    updates: [],
    duplicates: [],
    possibleCancellations: [],
    unresolvedDraftIds: [],
    blocked: false,
  };
  const usable = template && template.id === batch.templateId && template.ownerId === batch.ownerId ? template : undefined;

  // Drafts by date. Unresolved drafts make their date "uncertain": nothing there is proposed for cancellation.
  const byDate = new Map<LocalDate, { proposed: ProposedShift[]; kinds: Set<string> }>();
  const uncertain = new Set<LocalDate>();
  for (const s of batch.shifts) {
    const date = s.date.value;
    if (s.kind === 'off') {
      if (date) byDate.set(date, byDate.get(date) ?? { proposed: [], kinds: new Set() });
      if (date) byDate.get(date)!.kinds.add('off');
      if (s.unresolved.length) {
        proposal.unresolvedDraftIds.push(s.draftId);
        if (date) uncertain.add(date);
      }
      continue;
    }
    const draft = usable ? toEventDraft(batch, s, usable) : null;
    if (!draft || !date) {
      proposal.unresolvedDraftIds.push(s.draftId);
      if (date) uncertain.add(date);
      continue;
    }
    const entry = byDate.get(date) ?? { proposed: [], kinds: new Set<string>() };
    entry.proposed.push({ draftId: s.draftId, draft });
    entry.kinds.add(s.kind);
    byDate.set(date, entry);
  }

  const relevant = existing.filter((e) => isRotaRelevant(e, batch.calendarId));
  const multiDay = relevant.filter(isMultiDay);
  const existingByDate = new Map<LocalDate, CalendarEvent[]>();
  for (const e of relevant) {
    if (isMultiDay(e)) continue;
    const d = eventDate(e);
    existingByDate.set(d, [...(existingByDate.get(d) ?? []), e]);
  }
  const startKey = (x: CalendarEvent | EventDraft) => (x.timing === 'timed' ? Date.parse(x.start) : 0);

  for (const [date, entry] of [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const pool = [...(existingByDate.get(date) ?? [])].sort((a, b) => startKey(a) - startKey(b));
    const used = new Set<CalendarEvent>();
    const remaining: ProposedShift[] = [];
    // 1. Duplicates: same normalised identity, or an event created from this exact document.
    for (const p of [...entry.proposed].sort((a, b) => startKey(a.draft) - startKey(b.draft))) {
      const dup =
        pool.find((e) => !used.has(e) && sameIdentity(e, p.draft, date)) ??
        multiDay.find((e) => !used.has(e) && sameIdentity(e, p.draft, date)) ??
        pool.find((e) => !used.has(e) && e.source?.sourceFingerprint === batch.sourceFingerprint && normCode(e.shiftCode) === normCode(p.draft.shiftCode) && e.timing === p.draft.timing);
      if (dup) {
        if (!isMultiDay(dup)) used.add(dup);
        proposal.duplicates.push({ existing: dup, draftId: p.draftId });
      } else remaining.push(p);
    }
    // 2. Updates: pair what is left on the same date with the same timing type, in start order.
    for (const p of remaining) {
      const target = pool.find((e) => !used.has(e) && e.timing === p.draft.timing);
      if (target) {
        used.add(target);
        proposal.updates.push({ existing: target, proposed: { draftId: p.draftId, draft: { ...p.draft, id: target.id } as EventDraft } });
      } else {
        proposal.additions.push(p);
      }
    }
    // 3. Existing events on this date not matched by anything on the new rota.
    if (!uncertain.has(date)) {
      for (const e of pool) {
        if (used.has(e)) continue;
        const reason = entry.kinds.has('off')
          ? 'Your row shows a rest day on this date.'
          : entry.kinds.has('leave')
            ? 'Your row shows leave on this date.'
            : 'Not on the new rota for this date.';
        proposal.possibleCancellations.push({ existing: e, reason });
      }
    }
  }

  // Existing shifts on dates the rota covers but where the user's row is blank. Skipped
  // entirely when any header date is uncertain: a blank cell under an unreadable date
  // could belong to any day, so "blank" cannot be trusted.
  const datesUncertain = batch.shifts.some((s) => s.date.value === null) || batch.warnings.some((w) => w.code === 'ambiguous_date');
  if (batch.dateRange && batch.personRow.value !== null && !datesUncertain) {
    for (const [date, events] of existingByDate) {
      if (byDate.has(date) || uncertain.has(date)) continue;
      if (date < batch.dateRange.start || date > batch.dateRange.end) continue;
      for (const e of events) proposal.possibleCancellations.push({ existing: e, reason: 'Your row is blank on this date in the new rota.' });
    }
  }

  proposal.unresolvedDraftIds = [...new Set(proposal.unresolvedDraftIds)];
  proposal.blocked = proposal.unresolvedDraftIds.length > 0;
  return proposal;
}
