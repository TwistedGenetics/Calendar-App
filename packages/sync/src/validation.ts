// Strict validation of everything that crosses the wire into the core (and of
// what the client queues). Since contract v0.2 the validators come from
// @synclife/contracts; this module only normalises their output for the core
// (patch keys with `undefined` dropped, nested drafts/patches re-parsed so their
// normalised values are used) and keeps the v0.1 exports working.
import {
  CLEARABLE_EVENT_FIELDS,
  err,
  ok,
  parseCalendarPatch as contractParseCalendarPatch,
  parseEventDraft,
  parseEventPatch,
  parseEventQuery as contractParseEventQuery,
  parseRevisionedWriteMeta,
  parseWriteBatch as contractParseWriteBatch,
  parseWriteMeta as contractParseWriteMeta,
  uuidSchema,
} from '@synclife/contracts';
import type {
  BatchId,
  CalendarPatch,
  ChangeCursor,
  ContractError,
  EventDraft,
  EventId,
  EventPatch,
  EventQuery,
  Result,
  RevisionedWriteMeta,
  WriteMeta,
} from '@synclife/contracts';

export const invalid = (message: string, issues?: ContractError['issues'], reason?: string): Result<never> =>
  err('invalid', message, { ...(issues ? { issues } : {}), ...(reason ? { reason } : {}) });

/** Keys a patch may carry. Everything else (ids, server-managed fields, roles...) is rejected. */
export const PATCHABLE_KEYS = [
  'title',
  'kind',
  'location',
  'notes',
  'breakMinutes',
  'shiftCode',
  'recurrence',
  'recurrenceOf',
  'source',
  'leaveCoversWork',
  'zone',
  'timing',
  'start',
  'end',
  'startDate',
  'endDate',
] as const;

/** Optional fields a patch may clear with `null` (the contract's CLEARABLE_EVENT_FIELDS). */
export const CLEARABLE_KEYS = CLEARABLE_EVENT_FIELDS;

/**
 * A validated patch: only patchable keys, `null` only on clearable keys (meaning
 * "clear"), no `undefined` values. Identical on the wire and in-process since v0.2.
 */
export type WirePatch = Record<string, unknown>;

/** v0.2: drops keys whose value is `undefined` ("unchanged"); `null` (clear) is kept. */
export function encodePatch(patch: EventPatch): WirePatch {
  const out: WirePatch = {};
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) out[k] = v;
  return out;
}

/** v0.2: the wire form is the in-process form (`null` clears). Kept for v0.1 callers. */
export function decodePatch(wire: WirePatch): EventPatch {
  return { ...wire } as EventPatch;
}

/** Contract validation plus normalisation. A patch whose only keys are `undefined` is empty and therefore invalid. */
export function checkPatchShape(value: unknown): Result<WirePatch> {
  const p = parseEventPatch(value);
  if (!p.ok) return p;
  const out = encodePatch(p.value);
  if (Object.keys(out).length === 0) return invalid('Patch has no changes', [{ path: '', message: 'Empty patch' }]);
  return ok(out);
}

export function parseWriteMeta(value: unknown): Result<WriteMeta> {
  return contractParseWriteMeta(value);
}

export function parseRevisionedMeta(value: unknown): Result<RevisionedWriteMeta> {
  return parseRevisionedWriteMeta(value);
}

export function parseEventId(value: unknown): Result<EventId> {
  return uuidSchema.safeParse(value).success ? ok(value as EventId) : invalid('Event id must be a UUID', [{ path: 'id', message: 'Expected UUID' }]);
}

export function parseCalendarPatch(value: unknown): Result<CalendarPatch> {
  return contractParseCalendarPatch(value);
}

export type WireBatchOperation =
  | { op: 'create'; draft: EventDraft }
  | { op: 'update'; id: EventId; patch: WirePatch; expectedRevision: number }
  | { op: 'delete'; id: EventId; expectedRevision: number }
  | { op: 'restore'; id: EventId; expectedRevision: number };

export interface WireBatch {
  batchId: BatchId;
  operations: WireBatchOperation[];
}

export const MAX_BATCH_OPERATIONS = 500;

/** Contract batch validation; nested drafts and patches are re-parsed so their normalised values are used. */
export function parseWriteBatch(value: unknown): Result<WireBatch> {
  const b = contractParseWriteBatch(value);
  if (!b.ok) return b;
  const operations: WireBatchOperation[] = [];
  for (let i = 0; i < b.value.operations.length; i++) {
    const op = b.value.operations[i]!;
    if (op.op === 'create') {
      const d = parseEventDraft(op.draft);
      if (!d.ok) return invalid('Invalid event draft in batch', (d.error.issues ?? []).map((x) => ({ ...x, path: `operations.${i}.draft.${x.path}` })));
      operations.push({ op: 'create', draft: d.value });
    } else if (op.op === 'update') {
      const p = checkPatchShape(op.patch);
      if (!p.ok) return invalid(p.error.message, (p.error.issues ?? []).map((x) => ({ ...x, path: `operations.${i}.patch${x.path ? `.${x.path}` : ''}` })));
      operations.push({ op: 'update', id: op.id, patch: p.value, expectedRevision: op.expectedRevision });
    } else {
      operations.push({ op: op.op, id: op.id, expectedRevision: op.expectedRevision });
    }
  }
  return ok({ batchId: b.value.batchId, operations });
}

export function parseEventQuery(value: unknown): Result<EventQuery> {
  return contractParseEventQuery(value);
}

export function isCursor(value: unknown): value is ChangeCursor | null {
  return value === null || (typeof value === 'string' && value.length > 0 && value.length <= 200);
}
