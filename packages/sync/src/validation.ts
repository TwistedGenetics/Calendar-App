// Strict validation of everything that crosses the wire into the backend (and of
// what the client queues). Drafts and full events use the contract validators;
// the contract has no patch/meta/batch/query validators yet, so they live here
// (see docs/contract-proposals/sync-001-patch-and-meta-validation.md).
import { err, instantSchema, ok, parseEventDraft } from '@synclife/contracts';
import type {
  BatchId,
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
import { isPlainObject, isUuid } from './util';

export const invalid = (message: string, issues?: ContractError['issues']): Result<never> =>
  err('invalid', message, issues ? { issues } : {});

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
  'zone',
  'timing',
  'start',
  'end',
  'startDate',
  'endDate',
] as const;

/** Optional fields a patch may remove. On the wire removal is `null`; in-process it is an own key set to `undefined`. */
export const CLEARABLE_KEYS = ['location', 'notes', 'breakMinutes', 'shiftCode', 'recurrence', 'recurrenceOf', 'source'] as const;

const PATCHABLE = new Set<string>(PATCHABLE_KEYS);
const CLEARABLE = new Set<string>(CLEARABLE_KEYS);

/**
 * Wire form of an EventPatch: JSON cannot carry `undefined`, so a cleared optional
 * field is sent as `null`. Values are re-validated after merging with the stored event.
 */
export type WirePatch = Record<string, unknown>;

export function encodePatch(patch: EventPatch): WirePatch {
  const out: WirePatch = {};
  for (const [k, v] of Object.entries(patch)) out[k] = v === undefined ? null : v;
  return out;
}

export function decodePatch(wire: WirePatch): EventPatch {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(wire)) out[k] = v === null ? undefined : v;
  return out as EventPatch;
}

/** Shape check only: allowed keys, non-empty, `null` only for clearable keys. Values are validated after merge. */
export function checkPatchShape(value: unknown): Result<WirePatch> {
  if (!isPlainObject(value)) return invalid('Patch must be an object');
  const keys = Object.keys(value);
  if (keys.length === 0) return invalid('Patch has no changes');
  const issues: { path: string; message: string }[] = [];
  for (const k of keys) {
    if (!PATCHABLE.has(k)) issues.push({ path: k, message: 'Field cannot be changed by a client' });
    else if ((value[k] === null || value[k] === undefined) && !CLEARABLE.has(k)) issues.push({ path: k, message: 'Required field cannot be cleared' });
  }
  if (issues.length > 0) return invalid('Patch contains fields that cannot be changed', issues);
  return ok(encodePatch(value as EventPatch));
}

function exactKeys(value: Record<string, unknown>, allowed: string[]): ContractError['issues'] {
  return Object.keys(value)
    .filter((k) => !allowed.includes(k))
    .map((k) => ({ path: k, message: 'Unrecognized key' }));
}

export function parseWriteMeta(value: unknown): Result<WriteMeta> {
  if (!isPlainObject(value)) return invalid('Write metadata must be an object');
  const extra = exactKeys(value, ['operationId']);
  if (extra && extra.length > 0) return invalid('Write metadata contains unrecognized keys', extra);
  if (!isUuid(value.operationId)) return invalid('operationId must be a UUID', [{ path: 'operationId', message: 'Expected UUID' }]);
  return ok({ operationId: value.operationId });
}

export function parseRevisionedMeta(value: unknown): Result<RevisionedWriteMeta> {
  if (!isPlainObject(value)) return invalid('Write metadata must be an object');
  const extra = exactKeys(value, ['operationId', 'expectedRevision']);
  if (extra && extra.length > 0) return invalid('Write metadata contains unrecognized keys', extra);
  if (!isUuid(value.operationId)) return invalid('operationId must be a UUID', [{ path: 'operationId', message: 'Expected UUID' }]);
  const rev = value.expectedRevision;
  if (typeof rev !== 'number' || !Number.isInteger(rev) || rev < 1) {
    return invalid('expectedRevision must be a positive integer', [{ path: 'expectedRevision', message: 'Expected integer >= 1' }]);
  }
  return ok({ operationId: value.operationId, expectedRevision: rev });
}

export function parseEventId(value: unknown): Result<EventId> {
  return isUuid(value) ? ok(value) : invalid('Event id must be a UUID', [{ path: 'id', message: 'Expected UUID' }]);
}

export type WireBatchOperation =
  | { op: 'create'; draft: EventDraft }
  | { op: 'update'; id: EventId; patch: WirePatch; expectedRevision: number }
  | { op: 'delete'; id: EventId; expectedRevision: number };

export interface WireBatch {
  batchId: BatchId;
  operations: WireBatchOperation[];
}

export const MAX_BATCH_OPERATIONS = 500;

function prefixIssues(e: ContractError, prefix: string): ContractError['issues'] {
  return (e.issues ?? [{ path: '', message: e.message }]).map((i) => ({ path: i.path ? `${prefix}.${i.path}` : prefix, message: i.message }));
}

/** Strict batch validation. Drafts are fully validated; patches are shape-checked (values are checked on merge). */
export function parseWriteBatch(value: unknown): Result<WireBatch> {
  if (!isPlainObject(value)) return invalid('Batch must be an object');
  const extra = exactKeys(value, ['batchId', 'operations']);
  if (extra && extra.length > 0) return invalid('Batch contains unrecognized keys', extra);
  if (!isUuid(value.batchId)) return invalid('batchId must be a UUID', [{ path: 'batchId', message: 'Expected UUID' }]);
  const ops = value.operations;
  if (!Array.isArray(ops) || ops.length === 0) return invalid('Batch needs at least one operation');
  if (ops.length > MAX_BATCH_OPERATIONS) return invalid(`Batch is limited to ${MAX_BATCH_OPERATIONS} operations`);
  const out: WireBatchOperation[] = [];
  for (let i = 0; i < ops.length; i++) {
    const raw: unknown = ops[i];
    const path = `operations.${i}`;
    if (!isPlainObject(raw)) return invalid('Batch operation must be an object', [{ path, message: 'Expected object' }]);
    if (raw.op === 'create') {
      const extraKeys = exactKeys(raw, ['op', 'draft']);
      if (extraKeys && extraKeys.length > 0) return invalid('Batch operation contains unrecognized keys', extraKeys.map((x) => ({ ...x, path: `${path}.${x.path}` })));
      const d = parseEventDraft(raw.draft);
      if (!d.ok) return invalid('Invalid event draft in batch', prefixIssues(d.error, `${path}.draft`));
      out.push({ op: 'create', draft: d.value });
    } else if (raw.op === 'update' || raw.op === 'delete') {
      const allowed = raw.op === 'update' ? ['op', 'id', 'patch', 'expectedRevision'] : ['op', 'id', 'expectedRevision'];
      const extraKeys = exactKeys(raw, allowed);
      if (extraKeys && extraKeys.length > 0) return invalid('Batch operation contains unrecognized keys', extraKeys.map((x) => ({ ...x, path: `${path}.${x.path}` })));
      if (!isUuid(raw.id)) return invalid('Event id must be a UUID', [{ path: `${path}.id`, message: 'Expected UUID' }]);
      const rev = raw.expectedRevision;
      if (typeof rev !== 'number' || !Number.isInteger(rev) || rev < 1) {
        return invalid('expectedRevision must be a positive integer', [{ path: `${path}.expectedRevision`, message: 'Expected integer >= 1' }]);
      }
      if (raw.op === 'update') {
        const p = checkPatchShape(raw.patch);
        if (!p.ok) return invalid(p.error.message, prefixIssues(p.error, `${path}.patch`));
        out.push({ op: 'update', id: raw.id, patch: p.value, expectedRevision: rev });
      } else {
        out.push({ op: 'delete', id: raw.id, expectedRevision: rev });
      }
    } else {
      return invalid('Unknown batch operation', [{ path: `${path}.op`, message: 'Expected create, update or delete' }]);
    }
  }
  return ok({ batchId: value.batchId, operations: out });
}

export function parseEventQuery(value: unknown): Result<EventQuery> {
  if (!isPlainObject(value)) return invalid('Query must be an object');
  const extra = exactKeys(value, ['window', 'calendarIds', 'includeDeleted']);
  if (extra && extra.length > 0) return invalid('Query contains unrecognized keys', extra);
  const w = value.window;
  if (!isPlainObject(w)) return invalid('Query window is required', [{ path: 'window', message: 'Expected object' }]);
  const wExtra = exactKeys(w, ['start', 'end']);
  if (wExtra && wExtra.length > 0) return invalid('Query window contains unrecognized keys', wExtra);
  if (!instantSchema.safeParse(w.start).success || !instantSchema.safeParse(w.end).success) {
    return invalid('Window bounds must be UTC instants', [{ path: 'window', message: 'Expected ISO 8601 UTC instants' }]);
  }
  const start = w.start as string;
  const end = w.end as string;
  if (Date.parse(end) <= Date.parse(start)) return invalid('Window end must follow start', [{ path: 'window.end', message: 'End must follow start' }]);
  const query: EventQuery = { window: { start, end } };
  if (value.calendarIds !== undefined) {
    if (!Array.isArray(value.calendarIds) || !value.calendarIds.every(isUuid)) {
      return invalid('calendarIds must be UUIDs', [{ path: 'calendarIds', message: 'Expected UUID array' }]);
    }
    query.calendarIds = [...(value.calendarIds as string[])];
  }
  if (value.includeDeleted !== undefined) {
    if (typeof value.includeDeleted !== 'boolean') return invalid('includeDeleted must be boolean', [{ path: 'includeDeleted', message: 'Expected boolean' }]);
    query.includeDeleted = value.includeDeleted;
  }
  return ok(query);
}

export function isCursor(value: unknown): value is ChangeCursor | null {
  return value === null || (typeof value === 'string' && value.length > 0 && value.length <= 200);
}
