// Connects the UI store to the RepositoryAdapter and implements every write the
// UI makes. No React here, so the whole flow is unit-testable. All writes carry a
// fresh operation ID and the revision the user last saw; typed errors
// (unauthorized, invalid, conflict, offline, not_found, unknown) are turned into
// accessible messages, and conflicts open the explicit resolution dialog.
import { err, ok } from '@synclife/contracts';
import type {
  BatchOperation,
  CalendarEvent,
  ConflictRecord,
  ContractError,
  EventDraft,
  EventPatch,
  IanaZone,
  LocalDate,
  Result,
  TimedEvent,
  Unsubscribe,
} from '@synclife/contracts';
import { createMockRepository, MockServer, supportsCalendarUpdates, type MockRepository } from '../adapters/mockRepository';
import { createDemoWorld } from '../data/seed';
import { randomUuid } from '../domain/ids';
import type { ImportPlan } from '../domain/rota';
import type { CalendarId, UserId } from '../domain/types';
import { deviceZone, toInstant } from '../domain/zoned';
import { describeError } from '../model/errors';
import { copyAsDraft, draftFromEditor, inversePatch, patchFromEditor, type EditorValues } from '../model/mapping';
import { engine } from '../services/engine';
import type { Action, ImportBatch, State, UndoAction } from './store';

export type SaveOutcome =
  | { ok: true }
  | { ok: false; code: ContractError['code']; message: string; fieldErrors: Record<string, string>; conflict: boolean };

export interface ImportRequest {
  plan: ImportPlan;
  batchId: string;
  calendarId: CalendarId;
  coverageUntil: LocalDate | null;
}

export interface Commands {
  /** Create, update, or move (atomic delete + create) an event from the editor. */
  saveEvent(values: EditorValues, draftId: string): Promise<SaveOutcome>;
  deleteEvent(viewId: string): Promise<void>;
  undo(action: UndoAction): Promise<void>;
  applyImport(request: ImportRequest): Promise<Result<ImportBatch>>;
  undoImport(id: string): Promise<void>;
  /** Returns false if the name was not changed (the field should show the stored name again). */
  renameCalendar(id: CalendarId, name: string): Promise<boolean>;
  resolveConflict(conflict: ConflictRecord, choice: 'local' | 'remote'): Promise<void>;
  setOnline(online: boolean): Promise<void>;
  /** Prototype: the partner edits an event on "another device" just before this device saves an edit to it. */
  simulateConflict(): Promise<void>;
  resetDemo(): Promise<void>;
}

export interface ControllerDeps {
  dispatch: (action: Action) => void;
  getState: () => State;
  now?: () => Date;
  newId?: () => string;
  zone?: () => IanaZone;
  createServer?: (now: Date) => MockServer;
}

export interface Controller {
  connect(user: UserId): Promise<void>;
  /** The adapter for the signed-in demo user (null before connecting). */
  repo(): MockRepository | null;
  server(): MockServer;
  commands: Commands;
  dispose(): void;
}

const FIELD_FOR_PATH: Record<string, string> = {
  title: 'title',
  start: 'start',
  end: 'end',
  endDate: 'date',
  startDate: 'date',
  calendarId: 'calendar',
  location: 'location',
  notes: 'notes',
};

function fieldErrors(error: ContractError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues ?? []) {
    const field = FIELD_FOR_PATH[issue.path.split('.').pop() ?? ''];
    if (field && !out[field]) out[field] = issue.message;
  }
  return out;
}

const YEAR_MS = 365 * 86_400_000;

export function createController(deps: ControllerDeps): Controller {
  const { dispatch, getState } = deps;
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? randomUuid;
  const zone = deps.zone ?? deviceZone;
  const makeServer = deps.createServer ?? ((at: Date) => new MockServer(createDemoWorld(at)));

  let server = makeServer(now());
  /** One adapter per demo user ("device"), kept while switching so offline queues survive. */
  let adapters = new Map<UserId, MockRepository>();
  let current: MockRepository | null = null;
  let unsubs: Unsubscribe[] = [];
  let generation = 0;

  const detach = () => {
    for (const u of unsubs) u();
    unsubs = [];
  };

  const adapterFor = (user: UserId): MockRepository => {
    let a = adapters.get(user);
    if (!a) {
      const userId = getState().household.userIds[user];
      a = createMockRepository(server, userId, { newId });
      adapters.set(user, a);
    }
    return a;
  };

  async function connect(user: UserId): Promise<void> {
    detach();
    const gen = ++generation;
    const repo = adapterFor(user);
    current = repo;
    unsubs.push(repo.subscribe((changes) => dispatch({ type: 'changes', events: changes.events, calendars: changes.calendars })));
    unsubs.push(repo.onSyncState((sync) => dispatch({ type: 'syncState', sync })));
    const [session, calendars, pulled] = await Promise.all([repo.getSession(), repo.listCalendars(), repo.pullChanges(null)]);
    // Offline devices cannot pull from the server: show what this device already has.
    const events =
      !pulled.ok && pulled.error.code === 'offline'
        ? await repo.listEvents({ window: { start: toInstant(now().getTime() - 3 * YEAR_MS), end: toInstant(now().getTime() + 3 * YEAR_MS) }, includeDeleted: true })
        : pulled.ok
          ? ok(pulled.value.events)
          : pulled;
    if (gen !== generation) return;
    const failure = [session, calendars, events].find((r) => !r.ok);
    if (failure && !failure.ok) {
      dispatch({ type: 'loadFailed' });
      dispatch({ type: 'toast', message: `Couldn’t load your calendars. ${describeError(failure.error, 'load')}`, tone: 'error' });
      return;
    }
    if (!session.ok || !calendars.ok || !events.ok) return;
    dispatch({ type: 'loaded', session: session.value, calendars: calendars.value, events: events.value, sync: repo.getSyncState() });
  }

  const requireRepo = (): MockRepository | null => current;

  const conflictFrom = (operationId: string, eventId: string, local: ConflictRecord['local'], error: ContractError): ConflictRecord | null => {
    const recorded = current?.getSyncState().conflicts.find((c) => c.operationId === operationId);
    if (recorded) return recorded;
    if (!error.current) return null;
    return { operationId, eventId, local, remote: error.current as CalendarEvent, detectedAt: toInstant(now()) };
  };

  const openConflict = (conflict: ConflictRecord, base?: CalendarEvent) =>
    dispatch({ type: 'openDialog', dialog: base ? { kind: 'conflict', conflict, base } : { kind: 'conflict', conflict } });

  const toastError = (error: ContractError, context: Parameters<typeof describeError>[1]) =>
    dispatch({ type: 'toast', message: describeError(error, context, getState().household), tone: 'error' });

  const calendarName = (calendarUuid: string): string => {
    const s = getState();
    const slot = s.household.calendarSlots[calendarUuid];
    return slot ? s.calendars[slot].name : 'the calendar';
  };

  async function saveEvent(values: EditorValues, draftId: string): Promise<SaveOutcome> {
    const fail = (error: ContractError, conflict = false): SaveOutcome => ({
      ok: false,
      code: error.code,
      message: describeError(error, 'save', getState().household),
      fieldErrors: fieldErrors(error),
      conflict,
    });
    const repo = requireRepo();
    if (!repo) return fail({ code: 'unknown', message: 'Not connected' });
    const s = getState();
    const z = zone();
    const calendarUuid = s.household.calendarIds[values.calendarId];
    const operationId = newId();
    let result: Result<CalendarEvent[]>;
    let added = false;

    if (!values.eventId) {
      const draft = draftFromEditor(values, s.household, draftId, z, engine);
      if (!draft.ok) return fail(draft.error);
      const r = await repo.createEvent(draft.value, { operationId });
      result = r.ok ? ok([r.value]) : r;
      added = true;
      if (!r.ok && r.error.code === 'conflict') {
        const c = conflictFrom(operationId, draftId, { kind: 'create', draft: draft.value }, r.error);
        if (c) openConflict(c);
        return fail(r.error, !!c);
      }
    } else {
      const latest = s.records[values.eventId];
      if (!latest) return fail({ code: 'not_found', message: 'Event not found' });
      // Compare with what the user saw when they opened the editor, not with what has arrived since.
      const existing = values.base?.id === values.eventId ? values.base : latest;
      if (existing.calendarId === calendarUuid) {
        const patch = patchFromEditor(existing, values, z, engine);
        if (!patch.ok) return fail(patch.error);
        if (Object.keys(patch.value).length === 0) {
          dispatch({ type: 'openDialog', dialog: null });
          dispatch({ type: 'toast', message: `No changes to “${existing.title}”` });
          return { ok: true };
        }
        const r = await repo.updateEvent(existing.id, patch.value, { operationId, expectedRevision: existing.revision });
        if (!r.ok && r.error.code === 'conflict') {
          const c = conflictFrom(operationId, existing.id, { kind: 'update', patch: patch.value }, r.error);
          if (c) openConflict(c, existing);
          return fail(r.error, !!c);
        }
        result = r.ok ? ok([r.value]) : r;
      } else {
        // Moving to another calendar: ids and calendars are immutable, so delete + create atomically.
        const fresh = draftFromEditor(values, s.household, newId(), z, engine);
        if (!fresh.ok) return fail(fresh.error);
        const carried: Partial<EventDraft> = { kind: existing.kind };
        if (existing.breakMinutes !== undefined) carried.breakMinutes = existing.breakMinutes;
        if (existing.shiftCode !== undefined) carried.shiftCode = existing.shiftCode;
        const draft = { ...fresh.value, ...carried } as EventDraft;
        const r = await repo.applyBatch(
          { batchId: newId(), operations: [{ op: 'delete', id: existing.id, expectedRevision: existing.revision }, { op: 'create', draft }] },
          { operationId },
        );
        result = r.ok ? ok(r.value.events) : r;
      }
    }
    if (!result.ok) return fail(result.error);
    const saved = result.value[result.value.length - 1]!;
    dispatch({ type: 'writeResult', events: result.value });
    dispatch({ type: 'openDialog', dialog: null });
    dispatch({ type: 'toast', message: `${added ? 'Added' : 'Updated'} “${saved.title}” in ${calendarName(saved.calendarId)}` });
    return { ok: true };
  }

  async function deleteEvent(viewId: string): Promise<void> {
    const repo = requireRepo();
    const s = getState();
    const view = s.events.find((e) => e.id === viewId);
    const existing = view ? s.records[view.eventId] : undefined;
    if (!repo || !existing) return toastError({ code: 'not_found', message: 'Event not found' }, 'delete');
    const operationId = newId();
    const r = await repo.deleteEvent(existing.id, { operationId, expectedRevision: existing.revision });
    if (!r.ok) {
      const c = r.error.code === 'conflict' ? conflictFrom(operationId, existing.id, { kind: 'delete' }, r.error) : null;
      if (c) openConflict(c, existing);
      else toastError(r.error, 'delete');
      return;
    }
    dispatch({ type: 'writeResult', events: [r.value] });
    dispatch({ type: 'openDialog', dialog: null });
    dispatch({ type: 'toast', message: `Deleted “${existing.title}”`, undo: { kind: 'restore', events: [existing] } });
  }

  async function undo(action: UndoAction): Promise<void> {
    if (action.kind === 'undoImport') return undoImport(action.id);
    const repo = requireRepo();
    if (!repo) return;
    dispatch({ type: 'dismissToast' });
    for (const e of action.events) {
      // The contract has no "restore": re-create the same content under a new id (proposal ui-002).
      const r = await repo.createEvent(copyAsDraft(e, newId()), { operationId: newId() });
      if (!r.ok) return toastError(r.error, 'restore');
      dispatch({ type: 'writeResult', events: [r.value] });
    }
  }

  async function applyImport(request: ImportRequest): Promise<Result<ImportBatch>> {
    const repo = requireRepo();
    if (!repo) return err('unknown', 'Not connected');
    const s = getState();
    const { plan } = request;
    const operations: BatchOperation[] = [
      ...plan.creates.map((draft): BatchOperation => ({ op: 'create', draft })),
      ...plan.updates.map(({ existing, patch }): BatchOperation => ({ op: 'update', id: existing.eventId, patch, expectedRevision: existing.revision })),
      ...plan.deletes.map((e): BatchOperation => ({ op: 'delete', id: e.eventId, expectedRevision: e.revision })),
    ];
    const r = await repo.applyBatch({ batchId: request.batchId, operations }, { operationId: newId() });
    if (!r.ok) return r;
    const inverse: BatchOperation[] = operations
      .map((op, i): BatchOperation => {
        const after = r.value.events[i]!;
        if (op.op === 'create') return { op: 'delete', id: after.id, expectedRevision: after.revision };
        const before = s.records[op.id]!;
        if (op.op === 'update') return { op: 'update', id: op.id, patch: inversePatch(before, op.patch) as EventPatch, expectedRevision: after.revision };
        return { op: 'create', draft: copyAsDraft(before, newId()) };
      })
      .reverse();
    const batch: ImportBatch = {
      id: request.batchId,
      calendarId: request.calendarId,
      counts: plan.counts,
      addedCount: plan.creates.length,
      inverse: { batchId: newId(), operations: inverse },
      at: now(),
      undone: false,
      previousCoverage: s.coverage,
    };
    dispatch({ type: 'writeResult', events: r.value.events });
    dispatch({ type: 'importApplied', batch, coverageUntil: request.coverageUntil });
    return ok(batch);
  }

  async function undoImport(id: string): Promise<void> {
    const repo = requireRepo();
    const batch = getState().imports.find((b) => b.id === id);
    if (!repo || !batch || batch.undone) return;
    const r = await repo.applyBatch(batch.inverse, { operationId: newId() });
    if (!r.ok) return toastError(r.error, 'undo');
    dispatch({ type: 'writeResult', events: r.value.events });
    dispatch({ type: 'importUndone', id });
  }

  async function renameCalendar(id: CalendarId, name: string): Promise<boolean> {
    const repo = requireRepo();
    const cal = getState().calendars[id];
    const trimmed = name.trim().slice(0, 40);
    if (!trimmed || trimmed === cal.name) return false;
    if (!repo || !supportsCalendarUpdates(repo)) {
      dispatch({ type: 'toast', message: 'Renaming calendars isn’t available with this connection yet. The name was not changed.', tone: 'error' });
      return false;
    }
    const r = await repo.updateCalendar(cal.contractId, { name: trimmed }, { operationId: newId(), expectedRevision: cal.revision });
    if (!r.ok) {
      toastError(r.error, 'rename');
      return false;
    }
    dispatch({ type: 'changes', events: [], calendars: [r.value] });
    return true;
  }

  async function resolveConflict(conflict: ConflictRecord, choice: 'local' | 'remote'): Promise<void> {
    const repo = requireRepo();
    if (!repo) return;
    const recorded = repo.getSyncState().conflicts.some((c) => c.operationId === conflict.operationId);
    let r: Result<CalendarEvent>;
    if (recorded) r = await repo.resolveConflict(conflict.operationId, { choose: choice });
    else if (choice === 'remote') r = ok(conflict.remote);
    else if (conflict.local.kind === 'delete') r = await repo.deleteEvent(conflict.eventId, { operationId: newId(), expectedRevision: conflict.remote.revision });
    else {
      const patch = conflict.local.kind === 'update' ? conflict.local.patch : (({ id: _i, calendarId: _c, ...rest }) => rest)(conflict.local.draft);
      r = await repo.updateEvent(conflict.eventId, patch as EventPatch, { operationId: newId(), expectedRevision: conflict.remote.revision });
    }
    if (!r.ok) {
      const again = repo.getSyncState().conflicts.find((c) => c.operationId === conflict.operationId);
      const s0 = getState();
      const base = s0.dialog?.kind === 'conflict' ? s0.dialog.base : undefined;
      if (again && r.error.code === 'conflict') openConflict(again, base);
      else {
        dispatch({ type: 'openDialog', dialog: null });
        toastError(r.error, 'resolve');
      }
      return;
    }
    dispatch({ type: 'writeResult', events: [r.value] });
    dispatch({ type: 'openDialog', dialog: null });
    const s = getState();
    const slot = s.household.userSlots[conflict.remote.updatedBy];
    const theirs = slot && conflict.remote.updatedBy !== s.household.actingUserId ? `${s.household.members[slot].name}’s` : 'the other';
    dispatch({ type: 'toast', message: choice === 'local' ? 'Kept your version.' : `Kept ${theirs} version.` });
  }

  async function setOnline(online: boolean): Promise<void> {
    const repo = requireRepo();
    if (!repo) return;
    await repo.setOnline(online);
    if (online) {
      const first = repo.getSyncState().conflicts[0];
      if (first) openConflict(first);
    }
  }

  async function simulateConflict(): Promise<void> {
    const repo = requireRepo();
    if (!repo) return;
    const s = getState();
    const familyId = s.household.calendarIds.family;
    const nowMs = now().getTime();
    const target = Object.values(s.records)
      .filter((e): e is TimedEvent => e.timing === 'timed' && !e.deletedAt && !e.recurrence && e.calendarId === familyId && Date.parse(e.start) > nowMs)
      .sort((a, b) => Number(b.title.startsWith('Dinner')) - Number(a.title.startsWith('Dinner')) || Date.parse(a.start) - Date.parse(b.start))[0];
    if (!target) {
      dispatch({ type: 'toast', message: 'No upcoming family event to use for the simulation.', tone: 'error' });
      return;
    }
    const partner: UserId = s.currentUser === 'jamie' ? 'sam' : 'jamie';
    // The partner, on another device, moves the event 30 minutes later.
    const other = createMockRepository(server, s.household.userIds[partner], { newId });
    const shift = (t: string) => toInstant(Date.parse(t) + 30 * 60_000);
    const theirs = await other.updateEvent(target.id, { start: shift(target.start), end: shift(target.end) }, { operationId: newId(), expectedRevision: target.revision });
    other.dispose();
    if (!theirs.ok) return toastError(theirs.error, 'save');
    // Meanwhile this device saves an edit made to the version it had seen.
    const operationId = newId();
    const patch: EventPatch = { notes: 'Bring dessert (edited on this device).' };
    const mine = await repo.updateEvent(target.id, patch, { operationId, expectedRevision: target.revision });
    if (mine.ok) {
      dispatch({ type: 'toast', message: 'Your edit is waiting to sync. Go back online to see the conflict.' });
      return;
    }
    const c = mine.error.code === 'conflict' ? conflictFrom(operationId, target.id, { kind: 'update', patch }, mine.error) : null;
    if (c) openConflict(c, target);
    else toastError(mine.error, 'save');
  }

  function disposeAdapters() {
    detach();
    for (const a of adapters.values()) a.dispose();
    adapters = new Map();
    current = null;
  }

  async function resetDemo(): Promise<void> {
    disposeAdapters();
    server = makeServer(now());
    dispatch({ type: 'resetDemo' });
    await connect('jamie');
  }

  return {
    connect,
    repo: () => current,
    server: () => server,
    dispose: () => {
      generation++;
      disposeAdapters();
    },
    commands: { saveEvent, deleteEvent, undo, applyImport, undoImport, renameCalendar, resolveConflict, setOnline, simulateConflict, resetDemo },
  };
}
