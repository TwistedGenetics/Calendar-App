// Connects the UI store to a household connection (services/connection.ts) and
// implements every action the UI takes: account and pairing flows through the
// contract AuthAdapter / PairingAdapter, and every calendar write through the
// contract RepositoryAdapterV2. No React here, so the whole flow is unit-testable.
// All writes carry a fresh operation ID and the revision the user last saw; typed
// errors (unauthorized, invalid, conflict, offline, not_found, unknown) become
// accessible messages, and conflicts open the explicit resolution dialog.
import { err, ok } from '@synclife/contracts';
import type {
  AccountInfo,
  BatchOperation,
  CalendarEvent,
  ConflictRecord,
  ContractError,
  EventDraft,
  EventPatch,
  IanaZone,
  LocalDate,
  PlatformServices,
  Result,
  TimedEvent,
  Unsubscribe,
} from '@synclife/contracts';
import { randomUuid } from '../domain/ids';
import type { ImportPlan } from '../domain/rota';
import type { CalendarId, UserId } from '../domain/types';
import { deviceZone, toInstant } from '../domain/zoned';
import { describeError } from '../model/errors';
import { copyAsDraft, draftFromEditor, inversePatch, patchFromEditor, type EditorValues } from '../model/mapping';
import { engine } from '../services/engine';
import { accountStatus, parseServerUrl, type AppConnection, type ConnectionConfig } from '../services/connection';
import { createDemoConnection } from '../services/demoConnection';
import { createServerConnection } from '../services/remoteConnection';
import type { UiRepository } from '../services/repositoryV2';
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

/** Outcome of an account form: field messages for the form, or nothing on success. */
export type FormOutcome = { ok: true } | { ok: false; message: string; fieldErrors: Record<string, string> };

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
  /** Removes a refused change from the list once the user has read it. */
  dismissRejected(operationId: string): Promise<void>;
  setOnline(online: boolean): Promise<void>;
  /** Prototype: the partner edits an event on "another device" while this device has an unsynced edit to it. */
  simulateConflict(): Promise<void>;
  resetDemo(): Promise<void>;
  /** Demo "Viewing as": sign this device in as the other seeded member. */
  viewAs(user: UserId): Promise<void>;
  // Accounts and pairing (contract AuthAdapter / PairingAdapter).
  useConnection(config: ConnectionConfig): Promise<FormOutcome>;
  signIn(email: string, password: string): Promise<FormOutcome>;
  signUp(displayName: string, email: string, password: string): Promise<FormOutcome>;
  signOut(): Promise<void>;
  createHousehold(name: string, workCalendarName: string): Promise<FormOutcome>;
  createInvite(): Promise<FormOutcome>;
  acceptInvite(code: string, workCalendarName: string): Promise<FormOutcome>;
  /** Re-reads the account (e.g. to see whether the partner has joined). */
  refreshAccount(): Promise<void>;
}

export interface ControllerDeps {
  dispatch: (action: Action) => void;
  getState: () => State;
  now?: () => Date;
  newId?: () => string;
  zone?: () => IanaZone;
  platform?: PlatformServices;
  /** Builds the connection for a configuration (tests inject a deterministic demo). */
  createConnection?: (config: ConnectionConfig) => Result<AppConnection>;
}

export interface Controller {
  /** First start: open the configured connection; the demo signs in as the remembered member. */
  start(config?: ConnectionConfig, demoUser?: UserId): Promise<void>;
  /** (Re)loads the signed-in account and, once paired, its household data. */
  connect(): Promise<void>;
  connection(): AppConnection;
  repo(): UiRepository | null;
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
/** Work calendar identities from docs/DESIGN.md: first member blue, the partner who joins purple. */
const WORK_COLOURS = { creator: '#4389EE', joiner: '#A16CE5' };

const ACCOUNT_MESSAGES: Record<string, string> = {
  invalid_credentials: 'The email or password isn’t right.',
  email_taken: 'An account with this email already exists. Sign in instead.',
  invite_not_found: 'That invite code isn’t valid. Check it with your partner.',
  invite_expired: 'That invite has expired. Ask your partner for a new code.',
  invite_used: 'That invite has already been used. Ask your partner for a new code.',
  invite_revoked: 'That invite was cancelled. Ask your partner for a new code.',
  self_invite: 'This is your own invite. Your partner needs to enter it on their device.',
  already_member: 'You’re already in a household.',
  household_full: 'That household already has two members.',
  household_not_pending: 'That household isn’t accepting a partner any more.',
  unsupported: 'Connecting to a household server isn’t available in this version yet. Use the demo for now.',
  rate_limited: 'Too many attempts. Wait a minute and try again.',
};

function formError(error: ContractError, fieldMap: Record<string, string> = {}): FormOutcome {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues ?? []) {
    const field = fieldMap[issue.path] ?? issue.path;
    if (!fieldErrors[field] && /^[a-zA-Z]+$/.test(field)) fieldErrors[field] = issue.message;
  }
  const reason = error.reason ?? error.issues?.find((i) => i.path === 'invite' || i.path === 'auth')?.message;
  const message =
    (reason && ACCOUNT_MESSAGES[reason]) ??
    (error.code === 'offline' ? 'You’re offline. Connect and try again.' : error.code === 'invalid' ? error.message : error.code === 'unauthorized' ? 'You’re not signed in any more. Sign in again.' : error.message || 'Something went wrong. Try again.');
  return { ok: false, message, fieldErrors };
}

const done: FormOutcome = { ok: true };

const messageOf = (error: ContractError): string => {
  const f = formError(error);
  return f.ok ? '' : f.message;
};

export function createController(deps: ControllerDeps): Controller {
  const { dispatch, getState } = deps;
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? randomUuid;
  const zone = deps.zone ?? deviceZone;
  const secureStorage = deps.platform?.secureStorage;
  const makeConnection =
    deps.createConnection ??
    ((config: ConnectionConfig): Result<AppConnection> => {
      if (config.mode === 'server') {
        const url = parseServerUrl(config.serverUrl ?? '');
        if (!url.ok) return url;
        if (!secureStorage) return err('unknown', 'Secure storage is not available on this device.');
        return createServerConnection(url.value, secureStorage, now);
      }
      return ok(createDemoConnection({ now, newId, ...(secureStorage ? { secureStorage } : {}) }));
    });

  let conn: AppConnection = (() => {
    const r = makeConnection({ mode: 'demo' });
    if (!r.ok) throw new Error('The demo connection could not be created');
    return r.value;
  })();
  let current: UiRepository | null = null;
  let unsubs: Unsubscribe[] = [];
  let generation = 0;

  const detach = () => {
    for (const u of unsubs) u();
    unsubs = [];
  };

  const publishConnection = (config: ConnectionConfig) =>
    dispatch({ type: 'connection', connection: { mode: conn.mode, label: conn.label, serverUrl: config.mode === 'server' ? (config.serverUrl ?? null) : null } });

  async function readAccount(): Promise<AccountInfo | null> {
    const r = await conn.auth.currentAccount();
    if (!r.ok) {
      if (r.error.code !== 'offline') dispatch({ type: 'toast', message: `Couldn’t check your account. ${messageOf(r.error)}`, tone: 'error' });
      return null;
    }
    return r.value;
  }

  async function connect(): Promise<void> {
    detach();
    current = null;
    const gen = ++generation;
    const account = await readAccount();
    if (gen !== generation) return;
    const status = accountStatus(account);
    dispatch({ type: 'account', status, info: account, demoHousehold: !!conn.demo?.isDemoHousehold(account?.householdId) });
    if (status !== 'ready') {
      dispatch({ type: 'signedOutData' });
      return;
    }
    const opened = await conn.openRepository();
    if (gen !== generation) return;
    if (!opened.ok) {
      dispatch({ type: 'loadFailed' });
      dispatch({ type: 'toast', message: `Couldn’t load your calendars. ${describeError(opened.error, 'load')}`, tone: 'error' });
      return;
    }
    const repo = opened.value;
    current = repo;
    unsubs.push(repo.subscribe((changes) => dispatch({ type: 'changes', events: changes.events, calendars: changes.calendars })));
    unsubs.push(repo.onSyncState((sync) => dispatch({ type: 'syncState', sync })));
    const window = { start: toInstant(now().getTime() - 3 * YEAR_MS), end: toInstant(now().getTime() + 3 * YEAR_MS) };
    const [session, calendars, events] = await Promise.all([repo.getSession(), repo.listCalendars(), repo.listEvents({ window, includeDeleted: true })]);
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

  async function start(config: ConnectionConfig = { mode: 'demo' }, demoUser: UserId = 'jamie'): Promise<void> {
    if (config.mode === 'server') {
      const r = makeConnection(config);
      if (r.ok) {
        conn.close();
        conn = r.value;
      } else dispatch({ type: 'toast', message: messageOf(r.error), tone: 'error' });
    }
    publishConnection(conn.mode === 'server' ? config : { mode: 'demo' });
    if (conn.demo) {
      const member = conn.demo.members[demoUser === 'sam' ? 1 : 0];
      if (member) await conn.demo.signInAsMember(member.userId);
    }
    await connect();
  }

  const requireRepo = (): UiRepository | null => current;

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
    // Undo restores the tombstone itself (contract v0.2 restoreEvent): same event ID, revision checked.
    dispatch({ type: 'toast', message: `Deleted “${existing.title}”`, undo: { kind: 'restore', events: [r.value] } });
  }

  async function undo(action: UndoAction): Promise<void> {
    if (action.kind === 'undoImport') return undoImport(action.id);
    const repo = requireRepo();
    if (!repo) return;
    dispatch({ type: 'dismissToast' });
    for (const tombstone of action.events) {
      const r = await repo.restoreEvent(tombstone.id, { operationId: newId(), expectedRevision: tombstone.revision });
      if (!r.ok) return toastError(r.error, 'restore');
      dispatch({ type: 'writeResult', events: [r.value] });
      dispatch({ type: 'toast', message: `Restored “${r.value.title}”` });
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
    if (!repo) return false;
    const r = await repo.updateCalendar(cal.contractId, { name: trimmed }, { operationId: newId(), expectedRevision: cal.revision });
    if (!r.ok) {
      if (r.error.reason === 'unsupported') dispatch({ type: 'toast', message: 'Renaming calendars isn’t available with this connection yet. The name was not changed.', tone: 'error' });
      else toastError(r.error, 'rename');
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

  async function dismissRejected(operationId: string): Promise<void> {
    const repo = requireRepo();
    if (!repo) return;
    await repo.dismissRejected(operationId);
    dispatch({ type: 'syncState', sync: repo.getSyncState() });
  }

  async function setOnline(online: boolean): Promise<void> {
    const repo = requireRepo();
    if (!repo || !conn.demo) return;
    await conn.demo.setOnline(online);
    await repo.whenIdle();
    dispatch({ type: 'syncState', sync: repo.getSyncState() });
    if (online) {
      const first = repo.getSyncState().conflicts[0];
      if (first) openConflict(first);
    }
  }

  async function simulateConflict(): Promise<void> {
    const repo = requireRepo();
    if (!repo || !conn.demo) return;
    const s = getState();
    const familyId = s.household.calendarIds.family;
    const nowMs = now().getTime();
    const target = Object.values(s.records)
      .filter((e): e is TimedEvent => e.timing === 'timed' && !e.deletedAt && !e.recurrence && e.calendarId === familyId && Date.parse(e.start) > nowMs)
      .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))[0];
    if (!target) {
      dispatch({ type: 'toast', message: 'No upcoming family event to use for the simulation.', tone: 'error' });
      return;
    }
    // This device edits the version it has (queued while briefly offline) ...
    await conn.demo.setOnline(false);
    const patch: EventPatch = { notes: 'Bring dessert (edited on this device).' };
    const mine = await repo.updateEvent(target.id, patch, { operationId: newId(), expectedRevision: target.revision });
    if (!mine.ok) {
      await conn.demo.setOnline(true);
      return toastError(mine.error, 'save');
    }
    // ... meanwhile the partner, on another device, moves the event 30 minutes later ...
    const shift = (t: string) => toInstant(Date.parse(t) + 30 * 60_000);
    const theirs = await conn.demo.asPartner((partner) =>
      partner.updateEvent(target.id, { start: shift(target.start), end: shift(target.end) }, { operationId: newId(), expectedRevision: target.revision }),
    );
    if (!theirs.ok || !theirs.value.ok) {
      await conn.demo.setOnline(true);
      return toastError(theirs.ok ? (theirs.value as { ok: false; error: ContractError }).error : theirs.error, 'save');
    }
    // ... and when this device reconnects, sync finds the conflict: nothing is overwritten.
    await conn.demo.setOnline(true);
    await repo.whenIdle();
    dispatch({ type: 'syncState', sync: repo.getSyncState() });
    const c = repo.getSyncState().conflicts.find((x) => x.eventId === target.id);
    if (c) openConflict(c, target);
    else dispatch({ type: 'toast', message: 'Your edit is waiting to sync.' });
  }

  async function resetDemo(): Promise<void> {
    detach();
    current = null;
    conn.close();
    const r = makeConnection({ mode: 'demo' });
    if (!r.ok) return;
    conn = r.value;
    dispatch({ type: 'resetDemo' });
    publishConnection({ mode: 'demo' });
    const first = conn.demo?.members[0];
    if (first) await conn.demo!.signInAsMember(first.userId);
    await connect();
  }

  async function viewAs(user: UserId): Promise<void> {
    if (!conn.demo) return;
    const member = conn.demo.members[user === 'sam' ? 1 : 0];
    if (!member) return;
    dispatch({ type: 'setUser', user });
    const r = await conn.demo.signInAsMember(member.userId);
    if (!r.ok) return toastError(r.error, 'load');
    await connect();
  }

  // ---------------------------------------------------------------- accounts and pairing

  async function useConnection(config: ConnectionConfig): Promise<FormOutcome> {
    if (config.mode === conn.mode && (config.mode === 'demo' || config.serverUrl === getState().connection.serverUrl)) return done;
    const r = makeConnection(config);
    if (!r.ok) return formError(r.error, { serverUrl: 'serverUrl' });
    detach();
    current = null;
    conn.close();
    conn = r.value;
    publishConnection(config);
    await connect();
    return done;
  }

  async function afterAuth(r: Result<unknown>, fields: Record<string, string>): Promise<FormOutcome> {
    if (!r.ok) return formError(r.error, fields);
    await connect();
    return done;
  }

  async function signIn(email: string, password: string): Promise<FormOutcome> {
    return afterAuth(await conn.auth.signIn({ email, password }), { email: 'email', password: 'password' });
  }

  async function signUp(displayName: string, email: string, password: string): Promise<FormOutcome> {
    return afterAuth(await conn.auth.signUp({ displayName, email, password }), { displayName: 'displayName', email: 'email', password: 'password' });
  }

  async function signOut(): Promise<void> {
    const pending = current?.getSyncState().pendingOperations ?? 0;
    detach();
    current = null;
    const r = await conn.auth.signOut();
    dispatch({ type: 'signedOutData' });
    dispatch({ type: 'account', status: 'signed-out', info: null, demoHousehold: false });
    if (!r.ok) toastError(r.error, 'load');
    else dispatch({ type: 'toast', message: pending ? `Signed out. ${pending} unsynced change${pending === 1 ? ' was' : 's were'} removed from this device.` : 'Signed out. This device’s copy of your calendars was removed.' });
  }

  async function createHousehold(name: string, workCalendarName: string): Promise<FormOutcome> {
    const r = await conn.pairing.createHousehold({ name: name.trim(), workCalendar: { name: workCalendarName.trim(), color: WORK_COLOURS.creator } });
    return afterAuth(r, { name: 'householdName', 'workCalendar.name': 'workCalendarName', workCalendar: 'workCalendarName' });
  }

  async function createInvite(): Promise<FormOutcome> {
    const r = await conn.pairing.createInvite({ ttlMinutes: 24 * 60 });
    if (!r.ok) return formError(r.error);
    dispatch({ type: 'invite', invite: r.value });
    return done;
  }

  async function acceptInvite(code: string, workCalendarName: string): Promise<FormOutcome> {
    const r = await conn.pairing.acceptInvite({ code: code.trim(), workCalendar: { name: workCalendarName.trim(), color: WORK_COLOURS.joiner } });
    if (r.ok) dispatch({ type: 'toast', message: `You’ve joined the household. Welcome!` });
    return afterAuth(r, { code: 'code', 'workCalendar.name': 'workCalendarName', workCalendar: 'workCalendarName' });
  }

  async function refreshAccount(): Promise<void> {
    await connect();
  }

  return {
    start,
    connect,
    connection: () => conn,
    repo: () => current,
    dispose: () => {
      generation++;
      detach();
      conn.close();
    },
    commands: {
      saveEvent,
      deleteEvent,
      undo,
      applyImport,
      undoImport,
      renameCalendar,
      resolveConflict,
      dismissRejected,
      setOnline,
      simulateConflict,
      resetDemo,
      viewAs,
      useConnection,
      signIn,
      signUp,
      signOut,
      createHousehold,
      createInvite,
      acceptInvite,
      refreshAccount,
    },
  };
}
