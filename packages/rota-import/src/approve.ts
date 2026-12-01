// approve() and undo(). approve() turns an ImportProposal plus the user's explicit
// decisions into ONE atomic WriteBatch on the user's own work calendar, and returns
// a receipt with a revision-aware inverse batch. undo() applies that inverse only if
// none of the touched events changed since; otherwise it reports the conflicts.
import { err, instantSchema, ok, parseEventDraft, uuidSchema } from '@synclife/contracts';
import type {
  ApprovalDecisions,
  BatchOperation,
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

const SERVER_FIELDS = ['householdId', 'revision', 'createdBy', 'updatedBy', 'createdAt', 'updatedAt', 'deletedAt'] as const;
const TIMED_KEYS = ['timing', 'start', 'end', 'zone'] as const;
const ALL_DAY_KEYS = ['timing', 'startDate', 'endDate', 'zone'] as const;

export const inverseBatchIdFor = (batchId: string) => uuidFromSeed(`${batchId}:undo`);
export const restoredEventIdFor = (batchId: string, eventId: string) => uuidFromSeed(`${batchId}:restore:${eventId}`);

type Loose = Record<string, unknown>;

/** Fields of `draft` that differ from `existing`. Only fields the inverse can restore exactly are touched where possible. */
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
  // Provenance: only replaced where the event already has one (an absent field cannot be cleared on undo).
  if (existing.source && JSON.stringify(existing.source) !== JSON.stringify(draft.source)) patch.source = draft.source;
  return patch as EventPatch;
}

/** Original values of every key in `patch` (keys the event did not have cannot be cleared; see REPORT.md). */
export function inversePatch(existing: CalendarEvent, patch: EventPatch): EventPatch {
  const e = existing as unknown as Loose;
  const out: Loose = {};
  const keys = Object.keys(patch);
  if (keys.includes('timing')) for (const k of existing.timing === 'timed' ? TIMED_KEYS : ALL_DAY_KEYS) out[k] = e[k];
  for (const k of keys) if (!(k in out) && e[k] !== undefined) out[k] = e[k];
  return out as EventPatch;
}

function draftFromEvent(e: CalendarEvent, id: string): EventDraft {
  const copy: Loose = { ...(e as unknown as Loose), id };
  for (const k of SERVER_FIELDS) delete copy[k];
  return copy as unknown as EventDraft;
}

async function checkDestination(repo: RepositoryAdapter, calendarId: string, userId: UserId): Promise<Result<Calendar>> {
  const session = await repo.getSession();
  if (!session.ok) return session;
  if (session.value.userId !== userId) return err('unauthorized', 'Only the signed-in person can approve or undo their own rota import.');
  const calendars = await repo.listCalendars();
  if (!calendars.ok) return calendars;
  const cal = calendars.value.find((c) => c.id === calendarId);
  if (!cal || cal.kind !== 'work' || cal.ownerId !== userId || cal.householdId !== session.value.householdId) {
    return err('unauthorized', 'Rota imports can only go into your own work calendar.');
  }
  return ok(cal);
}

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

function checkProposal(p: ImportProposal, d: ApprovalDecisions): Result<void> {
  const bad = (message: string) => err('invalid', message);
  if (!p || typeof p !== 'object' || !uuidSchema.safeParse(p.batchId).success || !uuidSchema.safeParse(p.calendarId).success) return bad('The import proposal is not valid.');
  if (![p.additions, p.updates, p.duplicates, p.possibleCancellations, p.unresolvedDraftIds].every(Array.isArray)) return bad('The import proposal is not valid.');
  if (!d || !isStringArray(d.excluded) || !isStringArray(d.removeCancelled)) return bad('The approval decisions are not valid.');
  for (const a of p.additions) {
    const parsed = parseEventDraft(a.draft);
    if (!parsed.ok || a.draft.calendarId !== p.calendarId || a.draft.id !== eventIdFor(p.batchId, a.draftId)) return bad('The import proposal is not valid.');
    if (!['shift', 'leave'].includes(a.draft.kind) || a.draft.source?.type !== 'rota-import' || a.draft.source.importBatchId !== p.batchId) return bad('The import proposal is not valid.');
  }
  for (const u of p.updates) {
    const parsed = parseEventDraft(u.proposed.draft);
    if (!parsed.ok || u.existing.calendarId !== p.calendarId || u.proposed.draft.calendarId !== p.calendarId || u.proposed.draft.id !== u.existing.id) return bad('The import proposal is not valid.');
    if (!['shift', 'leave'].includes(u.proposed.draft.kind) || u.existing.deletedAt) return bad('The import proposal is not valid.');
  }
  for (const c of p.possibleCancellations) if (c.existing.calendarId !== p.calendarId || c.existing.deletedAt) return bad('The import proposal is not valid.');
  const draftIds = new Set([...p.additions.map((a) => a.draftId), ...p.updates.map((u) => u.proposed.draftId), ...p.duplicates.map((x) => x.draftId), ...p.unresolvedDraftIds]);
  if (d.excluded.some((id) => !draftIds.has(id))) return bad('An excluded entry is not part of this import.');
  const cancellable = new Set(p.possibleCancellations.map((c) => c.existing.id));
  if (d.removeCancelled.some((id) => !cancellable.has(id))) return bad('Only shifts listed as possible cancellations can be removed.');
  const open = p.unresolvedDraftIds.filter((id) => !d.excluded.includes(id));
  if (open.length) return bad(`${open.length} entr${open.length > 1 ? 'ies need' : 'y needs'} your answer before importing. Fill them in or leave them out.`);
  return ok(undefined);
}

export async function approveProposal(
  proposal: ImportProposal,
  decisions: ApprovalDecisions,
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
  const operations: BatchOperation[] = [];
  const originals = new Map<string, CalendarEvent>();
  for (const a of proposal.additions) if (!excluded.has(a.draftId)) operations.push({ op: 'create', draft: a.draft });
  for (const u of proposal.updates) {
    if (excluded.has(u.proposed.draftId)) continue;
    const patch = diffPatch(u.existing, u.proposed.draft);
    if (!Object.keys(patch).length) continue;
    operations.push({ op: 'update', id: u.existing.id, patch, expectedRevision: u.existing.revision });
    originals.set(u.existing.id, u.existing);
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
    } else {
      // Tombstones cannot be revived through the v0.1 contract; restore as a copy (see contract proposal rota-002).
      inverse.push({ op: 'create', draft: draftFromEvent(originals.get(o.id)!, restoredEventIdFor(proposal.batchId, o.id)) });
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
  const lo = valid.length ? Math.min(...valid) - 2 * day : base - 400 * day;
  const hi = valid.length ? Math.max(...valid) + 2 * day : base + 400 * day;
  return { start: new Date(lo).toISOString().replace(/\.\d{3}Z$/, 'Z'), end: new Date(hi).toISOString().replace(/\.\d{3}Z$/, 'Z') };
}

export interface UndoConflict {
  eventId: string;
  expectedRevision: number;
  /** null when the event no longer exists or was deleted. */
  actualRevision: number | null;
  deleted: boolean;
}

export async function undoReceipt(receipt: ImportReceipt, repo: RepositoryAdapter, meta: WriteMeta): Promise<Result<void>> {
  if (!meta || !uuidSchema.safeParse(meta.operationId).success) return err('invalid', 'Undo details are not valid.');
  if (!receipt || !receipt.applied || !receipt.inverse || !Array.isArray(receipt.applied.operations) || !Array.isArray(receipt.inverse.operations)) {
    return err('invalid', 'The import receipt is not valid.');
  }
  const dest = await checkDestination(repo, receipt.calendarId, receipt.approvedBy);
  if (!dest.ok) return dest;

  // The inverse may only touch what this import touched, or restore copies into the same calendar.
  const touched = new Set(receipt.applied.operations.map((o) => (o.op === 'create' ? o.draft.id : o.id)));
  for (const o of receipt.inverse.operations) {
    if (o.op === 'create') {
      if (o.draft.calendarId !== receipt.calendarId || !parseEventDraft(o.draft).ok) return err('invalid', 'The import receipt is not valid.');
    } else if (!touched.has(o.id)) return err('invalid', 'The import receipt is not valid.');
  }
  if (!receipt.inverse.operations.length) return ok(undefined);

  const listed = await repo.listEvents({ window: windowFor(receipt), calendarIds: [receipt.calendarId], includeDeleted: true });
  if (listed.ok) {
    const current = new Map(listed.value.map((e) => [e.id, e]));
    const conflicts: UndoConflict[] = [];
    for (const o of receipt.inverse.operations) {
      if (o.op === 'create') continue;
      const e = current.get(o.id);
      if (!e || e.deletedAt || e.revision !== o.expectedRevision) {
        conflicts.push({ eventId: o.id, expectedRevision: o.expectedRevision, actualRevision: e && !e.deletedAt ? e.revision : null, deleted: !e || !!e.deletedAt });
      }
    }
    if (conflicts.length) {
      return err('conflict', `${conflicts.length} imported shift${conflicts.length > 1 ? 's have' : ' has'} changed since the import, so nothing was undone. Review ${conflicts.length > 1 ? 'them' : 'it'} first.`, {
        current: { conflicts },
      });
    }
  }
  const applied = await repo.applyBatch(receipt.inverse, meta);
  if (!applied.ok) return applied;
  return ok(undefined);
}
