// approve() and undo(). approve() turns an ImportProposal plus the user's explicit
// decisions into ONE atomic WriteBatch on the user's own work calendar, and returns
// a receipt with a revision-aware inverse batch. undo() applies that inverse only if
// none of the touched events changed since; otherwise it reports the conflicts.
// Contract v0.2 (rota-002): removed shifts come back with `restore` (same ID) followed by an
// update that puts back every field, and fields an update added are cleared on undo with
// `null`, so undo is exact (SL-DATA-001).
import { CLEARABLE_EVENT_FIELDS, err, instantSchema, ok, parseEventDraft, uuidSchema } from '@synclife/contracts';
import type {
  ApprovalDecisions,
  BatchOperation,
  Session,
  Uuid,
  Calendar,
  CalendarEvent,
  EventDraft,
  EventPatch,
  ImportProposal,
  ImportReceipt,
  Instant,
  RepositoryAdapter,
  Result,
  UserId,
  WriteBatch,
  WriteMeta,
} from '@synclife/contracts';
import { eventIdFor } from './compare';
import { uuidFromSeed } from './ids';

const TIMED_KEYS = ['timing', 'start', 'end', 'zone'] as const;
const ALL_DAY_KEYS = ['timing', 'startDate', 'endDate', 'zone'] as const;

export const inverseBatchIdFor = (batchId: string) => uuidFromSeed(`${batchId}:undo`);
/** v0.1 only: ID of the copy a v0.1 receipt created to "restore" a removed shift. Kept for old receipts. */
export const restoredEventIdFor = (batchId: string, eventId: string) => uuidFromSeed(`${batchId}:restore:${eventId}`);

const CLEARABLE = new Set<string>(CLEARABLE_EVENT_FIELDS);

/**
 * The contract's decisions plus, proposed in rota-004, the leave the user explicitly confirmed
 * replaces their work on those days. `leaveCoversWork` (v0.3 event field) is set only from this
 * list: never inferred from a code, a label or the rota.
 */
export interface RotaApprovalDecisions extends ApprovalDecisions {
  /** Draft IDs of all-day leave entries (additions, updates or duplicates) the user confirmed replace work. */
  leaveCoversWork?: Uuid[];
}

/** ADR-021: deleted events stay restorable for this many days unless the session says otherwise. */
export const DEFAULT_DELETED_EVENT_DAYS = 30;
const DAY_MS = 86_400_000;

/** The retention period that applies to a session (ADR-021: 7-365 days, default 30). */
export function deletedEventDays(session: Pick<Session, 'retention'> | null | undefined): number {
  const d = session?.retention?.deletedEventDays;
  return typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= 3650 ? d : DEFAULT_DELETED_EVENT_DAYS;
}

/** When undo of this import stops being available (ADR-021), or null for an unreadable receipt. */
export function undoAvailableUntil(receipt: Pick<ImportReceipt, 'approvedAt'>, session?: Pick<Session, 'retention'> | null): Instant | null {
  const at = Date.parse(receipt?.approvedAt);
  if (!Number.isFinite(at)) return null;
  return new Date(at + deletedEventDays(session) * DAY_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const isAllDayLeave = (e: { kind: string; timing: string }) => e.kind === 'leave' && e.timing === 'all-day';
const IMPORT_KINDS = ['shift', 'leave', 'rest'];

type Loose = Record<string, unknown>;

/** Fields of `draft` that differ from `existing`. Timing changes (marker -> shift) carry the full timing fields. */
export function diffPatch(existing: CalendarEvent, draft: EventDraft): EventPatch {
  const e = existing as unknown as Loose;
  const d = draft as unknown as Loose;
  const patch: Loose = {};
  const timingKeys = draft.timing === 'timed' ? TIMED_KEYS : ALL_DAY_KEYS;
  const timingChanged = timingKeys.some((k) => (k === 'start' || k === 'end' ? Date.parse(String(e[k])) !== Date.parse(String(d[k])) : e[k] !== d[k]));
  if (timingChanged) for (const k of timingKeys) patch[k] = d[k];
  for (const k of ['title', 'kind', 'shiftCode', 'breakMinutes'] as const) {
    if (d[k] !== undefined && d[k] !== e[k]) patch[k] = d[k];
  }
  // Provenance: the event is now managed by this import. Undo clears it again with null (v0.2).
  if (draft.source && JSON.stringify(existing.source ?? null) !== JSON.stringify(draft.source)) patch.source = draft.source;
  return patch as EventPatch;
}

/**
 * Exact inverse of `patch` applied to `existing`: original values, `null` for clearable
 * fields the event did not have, and the full original timing when timing changed.
 */
export function inversePatch(existing: CalendarEvent, patch: EventPatch): EventPatch {
  const e = existing as unknown as Loose;
  const out: Loose = {};
  const keys = Object.keys(patch);
  if (keys.includes('timing') || keys.some((k) => (TIMED_KEYS as readonly string[]).includes(k) || (ALL_DAY_KEYS as readonly string[]).includes(k))) {
    for (const k of existing.timing === 'timed' ? TIMED_KEYS : ALL_DAY_KEYS) out[k] = e[k];
  }
  for (const k of keys) {
    if (k in out) continue;
    if (e[k] !== undefined) out[k] = e[k];
    else if (CLEARABLE.has(k)) out[k] = null;
  }
  return out as EventPatch;
}

/** Every field a client may set (EventPatch keys), in a stable order. */
const CONTENT_KEYS = ['title', 'kind', 'zone', 'location', 'notes', 'breakMinutes', 'shiftCode', 'recurrence', 'recurrenceOf', 'source', 'leaveCoversWork'] as const;

/**
 * A patch that makes an event equal to `original` in every client field: title, kind, zone,
 * timing and its fields, and every clearable field (null where `original` has none). Sent
 * right after `restore` so undo is exact even when a repository revives a tombstone without
 * some of its content (for example a cache that keeps tombstones without notes or location).
 */
export function fullContentPatch(original: CalendarEvent): EventPatch {
  const e = original as unknown as Loose;
  const out: Loose = {};
  for (const k of original.timing === 'timed' ? TIMED_KEYS : ALL_DAY_KEYS) out[k] = e[k];
  for (const k of CONTENT_KEYS) {
    if (e[k] !== undefined) out[k] = e[k];
    else if (CLEARABLE.has(k)) out[k] = null;
  }
  return out as EventPatch;
}

async function checkDestination(repo: RepositoryAdapter, calendarId: string, userId: UserId): Promise<Result<{ calendar: Calendar; session: Session }>> {
  const session = await repo.getSession();
  if (!session.ok) return session;
  if (session.value.userId !== userId) return err('unauthorized', 'Only the signed-in person can approve or undo their own rota import.');
  const calendars = await repo.listCalendars();
  if (!calendars.ok) return calendars;
  const cal = calendars.value.find((c) => c.id === calendarId);
  if (!cal || cal.kind !== 'work' || cal.ownerId !== userId || cal.householdId !== session.value.householdId) {
    return err('unauthorized', 'Rota imports can only go into your own work calendar.');
  }
  return ok({ calendar: cal, session: session.value });
}

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

function checkProposal(p: ImportProposal, d: RotaApprovalDecisions): Result<void> {
  const bad = (message: string) => err('invalid', message);
  if (!p || typeof p !== 'object' || !uuidSchema.safeParse(p.batchId).success || !uuidSchema.safeParse(p.calendarId).success) return bad('The import proposal is not valid.');
  if (![p.additions, p.updates, p.duplicates, p.possibleCancellations, p.unresolvedDraftIds].every(Array.isArray)) return bad('The import proposal is not valid.');
  if (!d || !isStringArray(d.excluded) || !isStringArray(d.removeCancelled)) return bad('The approval decisions are not valid.');
  for (const a of p.additions) {
    const parsed = parseEventDraft(a.draft);
    if (!parsed.ok || a.draft.calendarId !== p.calendarId || a.draft.id !== eventIdFor(p.batchId, a.draftId)) return bad('The import proposal is not valid.');
    if (!IMPORT_KINDS.includes(a.draft.kind) || (a.draft.kind === 'shift') !== (a.draft.timing === 'timed')) return bad('The import proposal is not valid.');
    if (a.draft.source?.type !== 'rota-import' || a.draft.source.importBatchId !== p.batchId) return bad('The import proposal is not valid.');
    // Never inferred: only the user's decision (below) may set it.
    if ('leaveCoversWork' in a.draft) return bad('The import proposal is not valid.');
  }
  for (const u of p.updates) {
    const parsed = parseEventDraft(u.proposed.draft);
    if (!parsed.ok || u.existing.calendarId !== p.calendarId || u.proposed.draft.calendarId !== p.calendarId || u.proposed.draft.id !== u.existing.id) return bad('The import proposal is not valid.');
    if (!IMPORT_KINDS.includes(u.proposed.draft.kind) || (u.proposed.draft.kind === 'shift') !== (u.proposed.draft.timing === 'timed') || u.existing.deletedAt) return bad('The import proposal is not valid.');
    if ('leaveCoversWork' in u.proposed.draft) return bad('The import proposal is not valid.');
  }
  for (const x of p.duplicates) if (!x || !x.existing || x.existing.calendarId !== p.calendarId || x.existing.deletedAt) return bad('The import proposal is not valid.');
  for (const c of p.possibleCancellations) if (c.existing.calendarId !== p.calendarId || c.existing.deletedAt) return bad('The import proposal is not valid.');
  const draftIds = new Set([...p.additions.map((a) => a.draftId), ...p.updates.map((u) => u.proposed.draftId), ...p.duplicates.map((x) => x.draftId), ...p.unresolvedDraftIds]);
  if (d.excluded.some((id) => !draftIds.has(id))) return bad('An excluded entry is not part of this import.');
  const cancellable = new Set(p.possibleCancellations.map((c) => c.existing.id));
  if (d.removeCancelled.some((id) => !cancellable.has(id))) return bad('Only shifts listed as possible cancellations can be removed.');
  const open = p.unresolvedDraftIds.filter((id) => !d.excluded.includes(id));
  if (open.length) return bad(`${open.length} entr${open.length > 1 ? 'ies need' : 'y needs'} your answer before importing. Fill them in or leave them out.`);
  if (d.leaveCoversWork !== undefined) {
    if (!isStringArray(d.leaveCoversWork)) return bad('The approval decisions are not valid.');
    const leave = new Set([
      ...p.additions.filter((a) => isAllDayLeave(a.draft)).map((a) => a.draftId),
      ...p.updates.filter((u) => isAllDayLeave(u.proposed.draft)).map((u) => u.proposed.draftId),
      ...p.duplicates.filter((x) => isAllDayLeave(x.existing)).map((x) => x.draftId),
    ]);
    if (d.leaveCoversWork.some((id) => !leave.has(id) || d.excluded.includes(id))) return bad('Only all-day leave you are importing can be marked as replacing work.');
  }
  return ok(undefined);
}

export async function approveProposal(
  proposal: ImportProposal,
  decisions: RotaApprovalDecisions,
  repo: RepositoryAdapter,
  meta: WriteMeta & { approvedBy: UserId; now: Instant },
): Promise<Result<ImportReceipt>> {
  if (!meta || !uuidSchema.safeParse(meta.operationId).success || !uuidSchema.safeParse(meta.approvedBy).success || !instantSchema.safeParse(meta.now).success) {
    return err('invalid', 'Approval details are not valid.');
  }
  const shape = checkProposal(proposal, decisions);
  if (!shape.ok) return shape;
  const dest = await checkDestination(repo, proposal.calendarId, meta.approvedBy);
  if (!dest.ok) return dest;

  const excluded = new Set(decisions.excluded);
  const remove = new Set(decisions.removeCancelled);
  const confirmedLeave = new Set(decisions.leaveCoversWork ?? []);
  const operations: BatchOperation[] = [];
  const originals = new Map<string, CalendarEvent>();
  for (const a of proposal.additions) {
    if (excluded.has(a.draftId)) continue;
    // v0.3 (ISS-060): set only on the user's explicit confirmation, never inferred.
    operations.push({ op: 'create', draft: confirmedLeave.has(a.draftId) ? { ...a.draft, leaveCoversWork: true } : a.draft });
  }
  for (const u of proposal.updates) {
    if (excluded.has(u.proposed.draftId)) continue;
    const patch = diffPatch(u.existing, u.proposed.draft);
    if (confirmedLeave.has(u.proposed.draftId) && u.existing.leaveCoversWork !== true) patch.leaveCoversWork = true;
    if (!Object.keys(patch).length) continue;
    operations.push({ op: 'update', id: u.existing.id, patch, expectedRevision: u.existing.revision });
    originals.set(u.existing.id, u.existing);
  }
  // The same leave was already in the calendar: the confirmation alone is the change.
  for (const x of proposal.duplicates) {
    if (excluded.has(x.draftId) || !confirmedLeave.has(x.draftId) || x.existing.leaveCoversWork === true) continue;
    operations.push({ op: 'update', id: x.existing.id, patch: { leaveCoversWork: true }, expectedRevision: x.existing.revision });
    originals.set(x.existing.id, x.existing);
  }
  for (const c of proposal.possibleCancellations) {
    if (!remove.has(c.existing.id)) continue;
    operations.push({ op: 'delete', id: c.existing.id, expectedRevision: c.existing.revision });
    originals.set(c.existing.id, c.existing);
  }
  const touched = operations.map((o) => (o.op === 'create' ? o.draft.id : o.id));
  if (new Set(touched).size !== touched.length) return err('invalid', 'The same shift appears twice in this import.');

  const applied: WriteBatch = { batchId: proposal.batchId, operations };
  const receipt: ImportReceipt = {
    batchId: proposal.batchId,
    calendarId: proposal.calendarId,
    applied,
    inverse: { batchId: inverseBatchIdFor(proposal.batchId), operations: [] },
    approvedBy: meta.approvedBy,
    approvedAt: meta.now,
  };
  if (!operations.length) return ok(receipt); // e.g. a re-import that only found duplicates: no writes

  const result = await repo.applyBatch(applied, { operationId: meta.operationId });
  if (!result.ok) return result;
  const byId = new Map(result.value.events.map((e) => [e.id, e]));
  const revisionAfter = (id: string, fallback: number) => byId.get(id)?.revision ?? fallback;

  const inverse: BatchOperation[] = [];
  for (const o of [...operations].reverse()) {
    if (o.op === 'create') inverse.push({ op: 'delete', id: o.draft.id, expectedRevision: revisionAfter(o.draft.id, 1) });
    else if (o.op === 'update') {
      inverse.push({ op: 'update', id: o.id, patch: inversePatch(originals.get(o.id)!, o.patch), expectedRevision: revisionAfter(o.id, o.expectedRevision + 1) });
    } else if (o.op === 'delete') {
      // v0.2: revive the tombstone itself, keeping the event's identity, then put back every
      // field exactly as it was before the import (in the same atomic batch).
      const tombstone = revisionAfter(o.id, o.expectedRevision + 1);
      inverse.push({ op: 'restore', id: o.id, expectedRevision: tombstone });
      inverse.push({ op: 'update', id: o.id, patch: fullContentPatch(originals.get(o.id)!), expectedRevision: tombstone + 1 });
    }
  }
  receipt.inverse = { batchId: inverseBatchIdFor(proposal.batchId), operations: inverse };
  return ok(receipt);
}

function windowFor(receipt: ImportReceipt): { start: Instant; end: Instant } {
  const times: number[] = [];
  const collect = (x: Loose) => {
    for (const k of ['start', 'end']) if (typeof x[k] === 'string') times.push(Date.parse(x[k] as string));
    for (const k of ['startDate', 'endDate']) if (typeof x[k] === 'string') times.push(Date.parse(`${x[k] as string}T00:00:00Z`));
  };
  for (const o of [...receipt.applied.operations, ...receipt.inverse.operations]) {
    if (o.op === 'create') collect(o.draft as unknown as Loose);
    if (o.op === 'update') collect(o.patch as unknown as Loose);
  }
  const valid = times.filter(Number.isFinite);
  const day = 86_400_000;
  const base = Date.parse(receipt.approvedAt);
  // Removed events carry no times in the receipt: widen the window so their tombstones are listed.
  const removals = receipt.inverse.operations.some((o) => o.op === 'restore');
  let lo = valid.length ? Math.min(...valid) - 2 * day : base - 400 * day;
  let hi = valid.length ? Math.max(...valid) + 2 * day : base + 400 * day;
  if (removals) {
    lo = Math.min(lo, base - 400 * day);
    hi = Math.max(hi, base + 400 * day);
  }
  return { start: new Date(lo).toISOString().replace(/\.\d{3}Z$/, 'Z'), end: new Date(hi).toISOString().replace(/\.\d{3}Z$/, 'Z') };
}

export interface UndoConflict {
  eventId: string;
  expectedRevision: number;
  /** null when the event no longer exists or was deleted. */
  actualRevision: number | null;
  deleted: boolean;
}

/**
 * Undo of an import. `meta.now` (default: the device clock) is checked against the session's
 * retention (ADR-021): an import older than `Session.retention.deletedEventDays` (default 30)
 * cannot be undone, because the server may already have purged the events it removed. That is
 * reported before anything is written: `not_found` with reason 'restore_expired'.
 */
export async function undoReceipt(receipt: ImportReceipt, repo: RepositoryAdapter, meta: WriteMeta & { now?: Instant }): Promise<Result<void>> {
  if (!meta || !uuidSchema.safeParse(meta.operationId).success || (meta.now !== undefined && !instantSchema.safeParse(meta.now).success)) return err('invalid', 'Undo details are not valid.');
  if (!receipt || !receipt.applied || !receipt.inverse || !Array.isArray(receipt.applied.operations) || !Array.isArray(receipt.inverse.operations) || !instantSchema.safeParse(receipt.approvedAt).success) {
    return err('invalid', 'The import receipt is not valid.');
  }
  const dest = await checkDestination(repo, receipt.calendarId, receipt.approvedBy);
  if (!dest.ok) return dest;
  const days = deletedEventDays(dest.value.session);
  const now = meta.now !== undefined ? Date.parse(meta.now) : Date.now();
  if (now - Date.parse(receipt.approvedAt) > days * DAY_MS) {
    return err('not_found', `This import is more than ${days} days old, so it can no longer be undone. Change or delete those shifts in your calendar instead.`, { reason: 'restore_expired' });
  }

  // The inverse may only touch what this import touched (restore only what it removed).
  // Creates are accepted only from v0.1 receipts (restored copies) and only into the same calendar.
  const touched = new Set(receipt.applied.operations.map((o) => (o.op === 'create' ? o.draft.id : o.id)));
  const removed = new Set(receipt.applied.operations.filter((o) => o.op === 'delete').map((o) => (o as { id: string }).id));
  for (const o of receipt.inverse.operations) {
    if (o.op === 'create') {
      if (o.draft.calendarId !== receipt.calendarId || !parseEventDraft(o.draft).ok) return err('invalid', 'The import receipt is not valid.');
    } else if (o.op === 'restore') {
      if (!removed.has(o.id)) return err('invalid', 'The import receipt is not valid.');
    } else if (!touched.has(o.id)) return err('invalid', 'The import receipt is not valid.');
  }
  if (!receipt.inverse.operations.length) return ok(undefined);

  // Friendly pre-check: report every changed event at once, walking the inverse operations
  // in order (a restored event is then updated in the same batch). The repository still checks
  // each expected revision atomically, so anything missing from the listing is caught there.
  const listed = await repo.listEvents({ window: windowFor(receipt), calendarIds: [receipt.calendarId], includeDeleted: true });
  if (listed.ok) {
    const state = new Map(listed.value.map((e) => [e.id, { revision: e.revision, deleted: !!e.deletedAt }]));
    const conflicts: UndoConflict[] = [];
    const reported = new Set<string>();
    for (const o of receipt.inverse.operations) {
      if (o.op === 'create') continue;
      const cur = state.get(o.id);
      if (!cur || reported.has(o.id)) continue;
      const wantDeleted = o.op === 'restore';
      if (cur.deleted !== wantDeleted || cur.revision !== o.expectedRevision) {
        conflicts.push({ eventId: o.id, expectedRevision: o.expectedRevision, actualRevision: cur.deleted && !wantDeleted ? null : cur.revision, deleted: cur.deleted });
        reported.add(o.id);
        continue;
      }
      state.set(o.id, { revision: cur.revision + 1, deleted: o.op === 'delete' });
    }
    // A retry of an undo that already went through (its reply was lost) finds every event in
    // its after-undo state: hand it to the repository, which replays the same operation ID.
    const finalState = new Map<string, { revision: number; deleted: boolean }>();
    for (const o of receipt.inverse.operations) {
      if (o.op === 'create') continue;
      finalState.set(o.id, { revision: o.expectedRevision + 1, deleted: o.op === 'delete' });
    }
    const listedById = new Map(listed.value.map((e) => [e.id, e]));
    const alreadyApplied = [...finalState].every(([id, f]) => {
      const e = listedById.get(id);
      return !e || (e.revision === f.revision && !!e.deletedAt === f.deleted);
    });
    if (conflicts.length && !alreadyApplied) {
      return err('conflict', `${conflicts.length} imported shift${conflicts.length > 1 ? 's have' : ' has'} changed since the import, so nothing was undone. Review ${conflicts.length > 1 ? 'them' : 'it'} first.`, {
        current: { conflicts },
      });
    }
  }
  const applied = await repo.applyBatch(receipt.inverse, { operationId: meta.operationId });
  if (!applied.ok) return applied;
  return ok(undefined);
}
