// compare(): DraftBatch + existing events -> ImportProposal. Pure. Nothing is ever
// removed here: existing shifts missing from the new rota are only *proposed* as
// possible cancellations, and the user decides each one in approve().
//
// Contract v0.2 (rota-001, ui-004):
//  - The batch is self-contained: `zone` and the `codes` snapshot give the time zone
//    and the event titles, so no template lookup is needed. A v0.1 batch (no zone or
//    codes) falls back to the template the adapter knows, or blocks.
//  - Rest days and leave become rota day markers: all-day events on the work calendar
//    with kind `rest` (rest day) or `leave` and the template code in `shiftCode`.
//    An existing identical marker is a duplicate; a marker on a date that now has a
//    shift is updated into that shift (never a cancellation prompt); a timed shift on
//    a date that now shows a rest day stays a *possible* cancellation for the user.
//  - `coveredDates` tells a blank cell from an unreadable column, so blank-day
//    cancellations are proposed only for dates the user's row really covers.
//  - `unresolvedReasons` says why each blocked draft is blocked.
import { parseDraftBatch, parseEventDraft } from '@synclife/contracts';
import type { CalendarEvent, DraftBatch, DraftShift, EventDraft, ImportProposal, LocalDate, ProposedShift, RotaTemplate, Uuid } from '@synclife/contracts';
import { addDays, localDateOf, resolveLocal } from './dates';
import { uuidFromSeed } from './ids';
import { normaliseKey } from './text';

export const normCode = (code: string | undefined | null) => (code ? normaliseKey(code).replace(/ /g, '') : '');

/** Event ID for a draft added by this batch: deterministic so retried approvals are idempotent. */
export const eventIdFor = (batchId: string, draftId: string) => uuidFromSeed(`${batchId}:event:${draftId}`);

type UnresolvedReason = 'missing_fields' | 'dst_gap' | 'dst_overlap' | 'template_unavailable';

/** What compare needs from the template: zone and code labels/kinds. */
export interface CodeBook {
  zone: string;
  codes: { code: string; label: string; kind: 'shift' | 'off' | 'leave' }[];
}

/** v0.2 batches carry their own code book; v0.1 batches need the template. */
export function codeBookFor(batch: DraftBatch, template: RotaTemplate | undefined): CodeBook | null {
  if (batch.zone && batch.codes && batch.codes.length) return { zone: batch.zone, codes: batch.codes };
  if (template && template.id === batch.templateId && template.ownerId === batch.ownerId) {
    return { zone: template.zone, codes: template.codes.map((c) => ({ code: c.code, label: c.label, kind: c.kind })) };
  }
  return null;
}

/** An all-day event on the work calendar that marks a rest day or leave (ui-004). */
export function isDayMarker(e: CalendarEvent, book?: CodeBook | null): boolean {
  if (e.timing !== 'all-day') return false;
  if (e.kind === 'rest' || e.kind === 'leave') return true;
  // Markers written before EventKind `rest` existed (UI sprint 1): kind `other` with a rest/leave code.
  if (e.kind === 'other' && e.shiftCode && book) {
    const def = book.codes.find((c) => normCode(c.code) === normCode(e.shiftCode));
    return !!def && def.kind !== 'shift';
  }
  return false;
}

const markerKindOf = (e: CalendarEvent, book?: CodeBook | null): 'rest' | 'leave' => {
  if (e.kind === 'leave') return 'leave';
  if (e.kind === 'rest') return 'rest';
  const def = book?.codes.find((c) => normCode(c.code) === normCode(e.shiftCode));
  return def?.kind === 'leave' ? 'leave' : 'rest';
};

/** Events the rota can speak for: single shifts, leave and rest-day markers in the destination calendar. */
export function isRotaRelevant(e: CalendarEvent, calendarId: string, book?: CodeBook | null): boolean {
  if (e.calendarId !== calendarId || e.deletedAt) return false;
  if (e.recurrence || e.recurrenceOf) return false; // series are out of scope (never touched)
  return e.kind === 'shift' || isDayMarker(e, book) || e.source?.type === 'rota-import';
}

function eventDate(e: CalendarEvent): LocalDate {
  return e.timing === 'timed' ? localDateOf(e.start, e.zone) : e.startDate;
}

const isMultiDay = (e: CalendarEvent) => e.timing === 'all-day' && addDays(e.startDate, 1) < e.endDate;

type Conversion = { ok: true; draft: EventDraft } | { ok: false; reasons: UnresolvedReason[] };

function toEventDraft(batch: DraftBatch, s: DraftShift, book: CodeBook | null): Conversion {
  if (s.unresolved.length || !s.date.value || !s.code.value) return { ok: false, reasons: ['missing_fields'] };
  if (!book) return { ok: false, reasons: ['template_unavailable'] };
  const date = s.date.value;
  const def = book.codes.find((c) => normCode(c.code) === normCode(s.code.value));
  if (!def || def.kind !== s.kind) return { ok: false, reasons: ['template_unavailable'] };
  const base = {
    id: eventIdFor(batch.batchId, s.draftId),
    calendarId: batch.calendarId,
    title: def.label.trim().slice(0, 200) || def.code,
    shiftCode: def.code.trim(),
    zone: book.zone,
    source: { type: 'rota-import' as const, importBatchId: batch.batchId, sourceFingerprint: batch.sourceFingerprint },
  };
  let draft: EventDraft;
  if (s.kind === 'leave' || s.kind === 'off') {
    draft = { ...base, kind: s.kind === 'leave' ? 'leave' : 'rest', timing: 'all-day', startDate: date, endDate: addDays(date, 1) };
  } else if (s.kind === 'shift') {
    if (!s.start.value || !s.end.value) return { ok: false, reasons: ['missing_fields'] };
    const start = resolveLocal(date, s.start.value, book.zone);
    const end = resolveLocal(s.endsNextDay ? addDays(date, 1) : date, s.end.value, book.zone);
    if (start.kind !== 'ok' || end.kind !== 'ok') {
      const reasons = new Set<UnresolvedReason>();
      for (const r of [start, end]) {
        if (r.kind === 'nonexistent') reasons.add('dst_gap');
        if (r.kind === 'ambiguous') reasons.add('dst_overlap');
      }
      return { ok: false, reasons: [...reasons] };
    }
    draft = { ...base, kind: 'shift', timing: 'timed', start: start.instant, end: end.instant };
    if (s.breakMinutes.value !== null) draft.breakMinutes = s.breakMinutes.value;
  } else {
    return { ok: false, reasons: ['missing_fields'] };
  }
  const checked = parseEventDraft(draft);
  return checked.ok ? { ok: true, draft: checked.value } : { ok: false, reasons: ['missing_fields'] };
}

function sameIdentity(e: CalendarEvent, d: EventDraft, date: LocalDate, book: CodeBook | null): boolean {
  if (e.shiftCode && normCode(e.shiftCode) !== normCode(d.shiftCode)) return false;
  if (d.timing === 'timed') return e.timing === 'timed' && Date.parse(e.start) === Date.parse(d.start) && Date.parse(e.end) === Date.parse(d.end);
  if (e.timing !== 'all-day' || !(e.startDate <= date && date < e.endDate)) return false;
  return isDayMarker(e, book) && markerKindOf(e, book) === d.kind;
}

const emptyProposal = (batch: DraftBatch): ImportProposal => ({
  batchId: batch.batchId,
  calendarId: batch.calendarId,
  additions: [],
  updates: [],
  duplicates: [],
  possibleCancellations: [],
  unresolvedDraftIds: [],
  unresolvedReasons: {},
  blocked: false,
});

export function compareBatch(batch: DraftBatch, existing: CalendarEvent[], template: RotaTemplate | undefined): ImportProposal {
  const proposal = emptyProposal(batch);
  const reasons: Record<Uuid, UnresolvedReason[]> = {};
  const block = (draftId: string, why: UnresolvedReason[]) => {
    proposal.unresolvedDraftIds.push(draftId);
    reasons[draftId] = [...new Set([...(reasons[draftId] ?? []), ...why])];
  };

  // A batch that does not validate is never converted (it may have been edited or truncated in storage).
  if (!parseDraftBatch(batch).ok) {
    for (const s of Array.isArray(batch.shifts) ? batch.shifts : []) if (s && typeof s.draftId === 'string') block(s.draftId, ['template_unavailable']);
    proposal.unresolvedDraftIds = [...new Set(proposal.unresolvedDraftIds)];
    proposal.unresolvedReasons = reasons;
    proposal.blocked = true;
    return proposal;
  }
  const book = codeBookFor(batch, template);

  // Drafts by date. Unresolved drafts make their date "uncertain": nothing there is proposed for cancellation.
  const byDate = new Map<LocalDate, { proposed: ProposedShift[]; kinds: Set<string> }>();
  const uncertain = new Set<LocalDate>();
  for (const s of batch.shifts) {
    const date = s.date.value;
    const conv = toEventDraft(batch, s, book);
    if (!conv.ok || !date) {
      block(s.draftId, conv.ok ? ['missing_fields'] : conv.reasons);
      if (date) uncertain.add(date);
      continue;
    }
    const entry = byDate.get(date) ?? { proposed: [], kinds: new Set<string>() };
    entry.proposed.push({ draftId: s.draftId, draft: conv.draft });
    entry.kinds.add(s.kind);
    byDate.set(date, entry);
  }

  const relevant = existing.filter((e) => isRotaRelevant(e, batch.calendarId, book));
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
        pool.find((e) => !used.has(e) && sameIdentity(e, p.draft, date, book)) ??
        multiDay.find((e) => sameIdentity(e, p.draft, date, book)) ??
        pool.find((e) => !used.has(e) && e.source?.sourceFingerprint === batch.sourceFingerprint && normCode(e.shiftCode) === normCode(p.draft.shiftCode) && e.timing === p.draft.timing);
      if (dup) {
        if (!isMultiDay(dup)) used.add(dup);
        proposal.duplicates.push({ existing: dup, draftId: p.draftId });
      } else remaining.push(p);
    }
    // 2. Updates, in start order:
    //    a shift replaces a shift on the same date; a marker replaces a marker (e.g. OFF -> AL);
    //    a shift replaces a rest/leave marker (the marker becomes the shift: same event, timing changes).
    const update = (p: ProposedShift, target: CalendarEvent) => {
      used.add(target);
      proposal.updates.push({ existing: target, proposed: { draftId: p.draftId, draft: { ...p.draft, id: target.id } as EventDraft } });
    };
    const leftover: ProposedShift[] = [];
    for (const p of remaining) {
      const sameType = pool.find((e) => !used.has(e) && (p.draft.timing === 'timed' ? e.timing === 'timed' : isDayMarker(e, book)));
      if (sameType) update(p, sameType);
      else leftover.push(p);
    }
    for (const p of leftover) {
      const marker = p.draft.timing === 'timed' ? pool.find((e) => !used.has(e) && isDayMarker(e, book)) : undefined;
      if (marker) update(p, marker);
      else proposal.additions.push(p);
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

  // Existing events on dates the user's row covers but leaves blank.
  if (batch.personRow.value !== null) {
    if (batch.coveredDates) {
      // v0.2: covered dates exclude unreadable columns, so a blank cell can be trusted.
      const covered = new Set(batch.coveredDates);
      for (const [date, events] of existingByDate) {
        if (byDate.has(date) || uncertain.has(date) || !covered.has(date)) continue;
        for (const e of events) proposal.possibleCancellations.push({ existing: e, reason: 'Your row is blank on this date in the new rota.' });
      }
    } else if (batch.dateRange) {
      // v0.1 batch: skipped entirely when any header date is uncertain, because a blank cell
      // under an unreadable date could belong to any day.
      const datesUncertain = batch.shifts.some((s) => s.date.value === null) || batch.warnings.some((w) => w.code === 'ambiguous_date');
      if (!datesUncertain) {
        for (const [date, events] of existingByDate) {
          if (byDate.has(date) || uncertain.has(date)) continue;
          if (date < batch.dateRange.start || date > batch.dateRange.end) continue;
          for (const e of events) proposal.possibleCancellations.push({ existing: e, reason: 'Your row is blank on this date in the new rota.' });
        }
      }
    }
  }

  proposal.unresolvedDraftIds = [...new Set(proposal.unresolvedDraftIds)];
  proposal.unresolvedReasons = reasons;
  proposal.blocked = proposal.unresolvedDraftIds.length > 0;
  return proposal;
}
