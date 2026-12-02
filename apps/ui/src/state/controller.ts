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
  BatchResult,
  CalendarEvent,
  DraftBatch,
  ImportProposal,
  ImportReceipt,
  RepositoryAdapter,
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
import { markerOperations, type ImportCounts, type MarkerPlan } from '../domain/rota';
import type { ImageDecoder, ImagePreparer, RotaApprovalDecisions, RotaImportAdapter } from '@synclife/rota-import';
import { createUiRotaAdapter, platformImageDecoder, platformImagePreparer } from '../services/rota';
import { createRotaReader, type RotaReader } from '../services/rotaReader';
import type { CalendarId, UserId } from '../domain/types';
import { deviceZone, toInstant } from '../domain/zoned';
import { describeError, type ErrorContext } from '../model/errors';
import { importUndoExpired, importUndoExpiredText, restoreExpiredText, undoConflicts, undoConflictText, undoDifferences, undoDifferenceText, undoExpiredText, undoWaitingText } from '../model/importUndo';
import { copyAsDraft, draftFromEditor, patchFromEditor, type EditorValues } from '../model/mapping';
import { engine } from '../services/engine';
import { accountFromSession, accountStatus, offersPersistentSignIn, connectionProblemText, parseServerUrl, type AppConnection, type ConnectionConfig } from '../services/connection';
import { createDemoConnection } from '../services/demoConnection';
import { createServerConnection } from '../services/remoteConnection';
import { reasonOf, type UiRepository } from '../services/repositoryV2';
import type { Action, ImportBatch, State, UndoAction } from './store';

export type SaveOutcome =
  | { ok: true }
  | { ok: false; code: ContractError['code']; message: string; fieldErrors: Record<string, string>; conflict: boolean };

export interface ImportRequest {
  batch: DraftBatch;
  proposal: ImportProposal;
  /** rota-import's decisions: the contract's plus rota-004 leaveCoversWork. */
  decisions: RotaApprovalDecisions;
  /** Rest-day markers added to the same atomic batch (domain/rota.ts, ui-004). */
  markers: MarkerPlan;
  counts: ImportCounts;
  calendarId: CalendarId;
  coverageUntil: LocalDate | null;
}

/**
 * Outcome of an account form: field messages for the form, or nothing on success.
 * `switched`: choosing the connection already signed in (this device still had a session
 * for that server), so there is no sign-in form to show.
 */
export type FormOutcome = { ok: true; switched?: boolean } | { ok: false; message: string; fieldErrors: Record<string, string> };

export interface Commands {
  /** Create, update, or move (atomic delete + create) an event from the editor. */
  saveEvent(values: EditorValues, draftId: string): Promise<SaveOutcome>;
  deleteEvent(viewId: string): Promise<void>;
  undo(action: UndoAction): Promise<void>;
  /** Approves a reviewed rota through @synclife/rota-import: one atomic batch on the user's own work calendar. */
  importRota(request: ImportRequest): Promise<Result<ImportBatch>>;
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
  /**
   * Chooses where to sign in. A different connection is only PENDING: the current
   * connection, its household, session and offline queue stay active until a sign-in or
   * new account on the pending one succeeds (ISS-030).
   */
  useConnection(config: ConnectionConfig): Promise<FormOutcome>;
  /** Backs out of "Connect to": forgets the pending connection; the current one was never touched. */
  cancelConnection(): void;
  /** `persist`: "Stay signed in" (ADR-020), honoured only where offersPersistentSignIn() is true. */
  signIn(email: string, password: string, persist?: boolean): Promise<FormOutcome>;
  signUp(displayName: string, email: string, password: string, persist?: boolean): Promise<FormOutcome>;
  signOut(): Promise<void>;
  createHousehold(name: string, workCalendarName: string): Promise<FormOutcome>;
  createInvite(): Promise<FormOutcome>;
  acceptInvite(code: string, workCalendarName: string): Promise<FormOutcome>;
  /** Re-reads the account (e.g. to see whether the partner has joined). */
  refreshAccount(): Promise<void>;
  /** Accessible wording for a failed operation, including why a household server can't be used (ISS-032). */
  explain(error: ContractError, context: ErrorContext): string;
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
  /** Decodes photos for preprocessing on the page (the fallback); default: the platform's (none in Node). */
  imageDecoder?: ImageDecoder | null;
  /** Prepares photos off the page's thread (ISS-050); default: the shell's OCR worker when it ships one. */
  imagePreparer?: ImagePreparer | null;
}

export interface Controller {
  /** First start: open the configured connection; the demo signs in as the remembered member. */
  start(config?: ConnectionConfig, demoUser?: UserId): Promise<void>;
  /** (Re)loads the signed-in account and, once paired, its household data. */
  connect(): Promise<void>;
  /** The active connection. */
  connection(): AppConnection;
  /** The connection sign-in and create-account act on: the pending one, else the active one. */
  authConnection(): AppConnection;
  repo(): UiRepository | null;
  rota: RotaImportAdapter;
  /** Reads a rota on this device: cancel, time-out, typed failures, phases. */
  reader: RotaReader;
  ocrEngine: string | null;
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
  // v0.3 KnownErrorReason (ADR-019, ADR-020)
  server_busy: 'The server is busy. Wait a minute and try again.',
  https_required: 'This server only accepts secure connections. Use its address starting with https://.',
  session_expired: 'You’ve been signed out. Sign in again; changes waiting on this device are kept.',
  device_key_mismatch: 'This device’s sign-in no longer matches the server. Sign in again; changes waiting on this device are kept.',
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
  let activeConfig: ConnectionConfig = { mode: 'demo' };
  /** Chosen on "Connect to" but not signed in yet; becomes `conn` only when a sign-in on it succeeds. */
  let candidate: { conn: AppConnection; config: ConnectionConfig } | null = null;
  let current: UiRepository | null = null;
  let unsubs: Unsubscribe[] = [];
  const imageDecoder = deps.imageDecoder === undefined ? platformImageDecoder() : deps.imageDecoder;
  const { adapter: rota, engine: ocrEngine } = createUiRotaAdapter(deps.platform, imageDecoder);
  const imagePreparer = deps.imagePreparer === undefined ? platformImagePreparer() : deps.imagePreparer;
  const reader = createRotaReader(ocrEngine, rota, { imageDecoder, imagePreparer });
  let generation = 0;

  const detach = () => {
    for (const u of unsubs) u();
    unsubs = [];
  };

  const viewOf = (c: AppConnection, config: ConnectionConfig) => ({ mode: c.mode, label: c.label, serverUrl: config.mode === 'server' ? (config.serverUrl ?? null) : null });
  const publishConnection = (config: ConnectionConfig) => {
    activeConfig = config;
    dispatch({ type: 'connection', connection: viewOf(conn, config) });
  };

  /** A connection problem (device offline, server unreachable, server error) worded for `c`, or null. */
  const problemText = (c: AppConnection, error: ContractError): string | null => {
    const problem = c.diagnose?.(error) ?? null;
    return problem ? connectionProblemText(problem, c.label) : null;
  };

  /** Form message for a failed account call on `c`: connection problems first, then the server's own answer. */
  const formErrorOn = (c: AppConnection, error: ContractError, fields: Record<string, string> = {}): FormOutcome => {
    const text = problemText(c, error);
    return text ? { ok: false, message: text, fieldErrors: {} } : formError(error, fields);
  };

  const explain = (error: ContractError, context: ErrorContext): string => describeError(error, context, getState().household, problemText(conn, error));

  /** The server could not be asked (device offline or server unreachable), as opposed to an answer. */
  const cannotReach = (c: AppConnection, error: ContractError): boolean => {
    const problem = c.diagnose?.(error) ?? null;
    return error.code === 'offline' || problem === 'device-offline' || problem === 'unreachable';
  };

  /**
   * The signed-in account. When the server can't be reached at start-up, this device's cached
   * household (its saved session) is used instead of showing sign-in (ISS-055); the existing
   * offline status shows, and queued changes sync when the server is back.
   */
  async function readAccount(): Promise<AccountInfo | null> {
    const r = await conn.auth.currentAccount();
    if (!r.ok) {
      if (conn.mode === 'server' && cannotReach(conn, r.error)) {
        const opened = await conn.openRepository();
        const session = opened.ok ? await opened.value.getSession() : null;
        if (session?.ok) return accountFromSession(session.value);
      }
      // Removed from the household: Sign in says so (sessionEnded.removed); it is not an error to report.
      if (reasonOf(r.error) === 'membership_revoked') return null;
      const text = problemText(conn, r.error);
      if (text && conn.diagnose?.(r.error) !== 'device-offline') dispatch({ type: 'toast', message: `Couldn’t check your account. ${text}`, tone: 'error' });
      else if (!text && r.error.code !== 'offline') dispatch({ type: 'toast', message: `Couldn’t check your account. ${messageOf(r.error)}`, tone: 'error' });
      return null;
    }
    return r.value;
  }

  /** Household server mode: why sync is offline, for the status badge (null in the demo and when online). */
  // The sync state carries no transport reason; the transport's own rule applies: offline while the
  // device has a network means the server could not be reached (sync-005 proposes the reason in SyncState).
  const syncProblem = (status: string) =>
    status === 'offline' && conn.diagnose ? conn.diagnose({ reason: (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine === false ? 'device_offline' : 'network' }) : null;

  async function connect(): Promise<void> {
    detach();
    current = null;
    const gen = ++generation;
    const before = getState();
    const account = await readAccount();
    if (gen !== generation) return;
    const status = accountStatus(account);
    // The session ended under this account (expired or revoked; not a sign-out): say so on
    // sign-in. The sync client keeps this account's queued changes for its next sign-in.
    if (!account && before.account.info && before.account.status !== 'signed-out') {
      const removed = before.sync.authProblem === 'membership_revoked';
      dispatch({ type: 'sessionEnded', ended: { name: before.account.info.displayName, pending: before.sync.pendingOperations, ...(removed ? { removed } : {}) } });
    }
    dispatch({ type: 'account', status, info: account, demoHousehold: !!conn.demo?.isDemoHousehold(account?.householdId) });
    if (status !== 'ready') {
      dispatch({ type: 'signedOutData' });
      return;
    }
    const opened = await conn.openRepository();
    if (gen !== generation) return;
    if (!opened.ok) {
      dispatch({ type: 'loadFailed' });
      dispatch({ type: 'toast', message: `Couldn’t load your calendars. ${explain(opened.error, 'load')}`, tone: 'error' });
      return;
    }
    const repo = opened.value;
    current = repo;
    unsubs.push(repo.subscribe((changes) => dispatch({ type: 'changes', events: changes.events, calendars: changes.calendars })));
    unsubs.push(
      repo.onSyncState((sync) => {
        dispatch({ type: 'syncState', sync });
        dispatch({ type: 'connectionProblem', problem: syncProblem(sync.status) });
        if (sync.status !== 'offline') void retryPendingUndos();
        // No longer in the household (left on another device, or removed by the partner): the server
        // has ended this device's sessions (@synclife/sync wipes them). Re-read the account at once,
        // which ends on Sign in with a note, instead of leaving the old calendar on screen.
        if (sync.authProblem === 'membership_revoked' && current === repo && gen === generation) void connect();
      }),
    );
    const window = { start: toInstant(now().getTime() - 3 * YEAR_MS), end: toInstant(now().getTime() + 3 * YEAR_MS) };
    const [session, calendars, events] = await Promise.all([repo.getSession(), repo.listCalendars(), repo.listEvents({ window, includeDeleted: true })]);
    if (gen !== generation) return;
    const failure = [session, calendars, events].find((r) => !r.ok);
    if (failure && !failure.ok) {
      dispatch({ type: 'loadFailed' });
      dispatch({ type: 'toast', message: `Couldn’t load your calendars. ${explain(failure.error, 'load')}`, tone: 'error' });
      return;
    }
    if (!session.ok || !calendars.ok || !events.ok) return;
    dispatch({ type: 'loaded', session: session.value, calendars: calendars.value, events: events.value, sync: repo.getSyncState() });
    dispatch({ type: 'connectionProblem', problem: syncProblem(repo.getSyncState().status) });
  }

  async function start(given: ConnectionConfig = { mode: 'demo' }, demoUser: UserId = 'jamie'): Promise<void> {
    const normalised = normaliseConfig(given);
    const config = normalised.ok ? normalised.value : ({ mode: 'demo' } as const);
    if (config.mode === 'server') {
      const r = makeConnection(config);
      if (r.ok) {
        conn.close();
        conn = r.value;
      } else dispatch({ type: 'toast', message: messageOf(r.error), tone: 'error' });
    }
    publishConnection(conn.mode === 'server' ? config : { mode: 'demo' });
    // ADR-020: a session this device was asked to keep is resumed (renewed) first. A server that
    // can't be reached leaves it in place; the cached household then opens (readAccount).
    if (conn.auth.resumeSession) {
      const resumed = await conn.auth.resumeSession().catch(() => null);
      if (resumed && !resumed.ok && !cannotReach(conn, resumed.error)) dispatch({ type: 'toast', message: `Couldn’t resume your sign-in. ${messageOf(resumed.error)}`, tone: 'error' });
    }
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

  const toastError = (error: ContractError, context: ErrorContext) => dispatch({ type: 'toast', message: explain(error, context), tone: 'error' });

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

  /**
   * sync-005: a restore refused as `not_deleted` means the event is already back (restored
   * elsewhere); `current` is the live event. That is the outcome asked for: success, no error.
   */
  const alreadyRestored = (r: Result<CalendarEvent>): Result<CalendarEvent> =>
    !r.ok && r.error.code === 'conflict' && reasonOf(r.error) === 'not_deleted' && r.error.current ? ok(r.error.current as CalendarEvent) : r;

  async function undo(action: UndoAction): Promise<void> {
    if (action.kind === 'undoImport') return undoImport(action.id);
    const repo = requireRepo();
    if (!repo) return;
    dispatch({ type: 'dismissToast' });
    for (const tombstone of action.events) {
      const r = alreadyRestored(await repo.restoreEvent(tombstone.id, { operationId: newId(), expectedRevision: tombstone.revision }));
      if (!r.ok) {
        // ADR-021: after the retention period a deleted entry is purged on the server.
        if (reasonOf(r.error) === 'restore_expired') return dispatch({ type: 'toast', message: restoreExpiredText(tombstone.title, getState().retentionDays), tone: 'error' });
        return toastError(r.error, 'restore');
      }
      dispatch({ type: 'writeResult', events: [r.value] });
      // v0.3 rule 2 (sync-004): offline, the restore is applied here and queued; it shows as waiting to sync.
      const queued = repo.getSyncState().status === 'offline';
      dispatch({ type: 'syncState', sync: repo.getSyncState() });
      dispatch({ type: 'toast', message: queued ? `Restored “${r.value.title}” on this device. It syncs when you’re back online.` : `Restored “${r.value.title}”` });
    }
  }

  async function importRota(request: ImportRequest): Promise<Result<ImportBatch>> {
    const repo = requireRepo();
    if (!repo) return err('unknown', 'Not connected');
    const s = getState();
    const { proposal } = request;
    const markerOps = markerOperations(request.markers);
    let captured: BatchResult | null = null;
    // approve() writes ONE batch; the UI's rest-day markers join that same atomic batch.
    const forApproval: RepositoryAdapter = {
      ...repo,
      async applyBatch(batch, meta) {
        const merged = batch.batchId === proposal.batchId && markerOps.length ? { ...batch, operations: [...batch.operations, ...markerOps] } : batch;
        const r = await repo.applyBatch(merged, meta);
        if (r.ok) captured = r.value;
        return r;
      },
    };
    const approved = await rota.approve(proposal, request.decisions, forApproval, { operationId: newId(), approvedBy: s.household.actingUserId, now: toInstant(now()) });
    if (!approved.ok) return approved;
    let receipt: ImportReceipt = approved.value;
    if (receipt.applied.operations.length === 0 && markerOps.length) {
      // Only markers to write (every shift was already in the calendar).
      const r = await repo.applyBatch({ batchId: proposal.batchId, operations: markerOps }, { operationId: newId() });
      if (!r.ok) return r;
      captured = r.value;
    }
    const result = captured as BatchResult | null;
    if (markerOps.length && result) {
      const after = result.events.slice(result.events.length - markerOps.length);
      const replaced = new Map(request.markers.deletes.map((e) => [e.id, e]));
      const undoMarkers = markerOps
        .map((op, i): BatchOperation => {
          if (op.op === 'create') return { op: 'delete', id: op.draft.id, expectedRevision: after[i]!.revision };
          const id = (op as { id: string }).id;
          return repo.supports.restore === 'native' ? { op: 'restore', id, expectedRevision: after[i]!.revision } : { op: 'create', draft: copyAsDraft(replaced.get(id)!, newId()) };
        })
        .reverse();
      receipt = {
        ...receipt,
        applied: { batchId: proposal.batchId, operations: [...receipt.applied.operations, ...markerOps] },
        inverse: { ...receipt.inverse, operations: [...undoMarkers, ...receipt.inverse.operations] },
      };
    }
    // What each touched event was before the import, so undo can be checked, not assumed (ISS-031).
    const before: Record<string, CalendarEvent | null> = {};
    for (const op of receipt.applied.operations) {
      const id = op.op === 'create' ? op.draft.id : op.id;
      if (id in before) continue;
      if (op.op === 'create') before[id] = null;
      else if (s.records[id]) before[id] = structuredClone(s.records[id]);
    }
    const batch: ImportBatch = {
      id: proposal.batchId,
      calendarId: request.calendarId,
      counts: request.counts,
      addedCount: request.counts.added,
      receipt,
      at: now(),
      undone: false,
      previousCoverage: s.coverage,
      before,
    };
    if (result) dispatch({ type: 'writeResult', events: result.events });
    dispatch({ type: 'importApplied', batch, coverageUntil: request.coverageUntil });
    return ok(batch);
  }

  /** Undo of an import in progress (one at a time per import). */
  const undoing = new Set<string>();

  /**
   * Re-reads the calendar (tombstones included) so the store and the checks below see what is
   * really there now. The checks use the listing itself: in React, getState() only reflects a
   * dispatch after the next render.
   */
  async function freshRecords(repo: UiRepository): Promise<Record<string, CalendarEvent>> {
    const window = { start: toInstant(now().getTime() - 3 * YEAR_MS), end: toInstant(now().getTime() + 3 * YEAR_MS) };
    const listed = await repo.listEvents({ window, includeDeleted: true });
    const records = { ...getState().records };
    if (listed.ok) {
      dispatch({ type: 'changes', events: listed.value, calendars: [] });
      for (const e of listed.value) records[e.id] = e;
    }
    return records;
  }

  /** Undone: the toast says "back as it was" only when every touched event really is (ISS-031). */
  function finishUndo(batch: ImportBatch, records: Record<string, CalendarEvent>): void {
    const differences = undoDifferences(batch.before, records);
    dispatch({
      type: 'importUndone',
      id: batch.id,
      exact: differences.length === 0,
      message: differences.length === 0 ? 'Import undone. Your calendar is back as it was.' : undoDifferenceText(differences, getState().household),
    });
  }

  async function undoImport(id: string): Promise<void> {
    const repo = requireRepo();
    const batch = getState().imports.find((b) => b.id === id);
    if (!repo || !batch || batch.undone || undoing.has(id)) return;
    if (importUndoExpired(batch, now(), getState().retentionDays)) {
      dispatch({ type: 'importUndoCleared', id });
      return dispatch({ type: 'toast', message: importUndoExpiredText(getState().retentionDays), tone: 'error' });
    }
    undoing.add(id);
    try {
      // One operation ID per undo, kept while it waits: a retry after a lost response can't apply it twice.
      const operationId = batch.undoOperationId ?? newId();
      dispatch({ type: 'dismissToast' });
      // The retention check (ADR-021) runs on this controller's clock, not the device's.
      const r = await rota.undo(batch.receipt, repo, { operationId, now: toInstant(now()) });
      if (r.ok) return finishUndo(batch, await freshRecords(repo));
      if (r.error.code === 'offline') {
        // Contract v0.2 rule 2: batches need a connection. The undo waits as pending (shown with the
        // waiting changes) and runs when this device is back online; nothing is applied half-way.
        dispatch({ type: 'importUndoPending', id, operationId });
        dispatch({ type: 'toast', message: undoWaitingText(conn.diagnose?.(r.error) === 'unreachable' ? conn.label : null) });
        return;
      }
      if (r.error.code === 'conflict') {
        const records = await freshRecords(repo);
        // A retry of an undo whose first response was lost finds the calendar already undone.
        if (undoDifferences(batch.before, records).length === 0) return finishUndo(batch, records);
        dispatch({ type: 'importUndoCleared', id });
        const conflicts = undoConflicts(batch.receipt, records, r.error);
        dispatch({ type: 'toast', message: undoConflictText(conflicts, batch, records, getState().household), tone: 'error' });
        return;
      }
      dispatch({ type: 'importUndoCleared', id });
      if (reasonOf(r.error) === 'restore_expired') dispatch({ type: 'toast', message: undoExpiredText(getState().retentionDays), tone: 'error' });
      else toastError(r.error, 'undo');
    } finally {
      undoing.delete(id);
    }
  }

  let undoRetry: Promise<void> | null = null;
  /** Runs undos that waited for a connection, after this device's queued changes have replayed. */
  function retryPendingUndos(): Promise<void> {
    const waiting = () => getState().imports.filter((b) => b.undoPending && !b.undone);
    if (!waiting().length) return Promise.resolve();
    return (undoRetry ??= (async () => {
      try {
        const repo = requireRepo();
        if (!repo) return;
        await repo.whenIdle();
        if (repo.getSyncState().status === 'offline') return;
        for (const b of waiting()) await undoImport(b.id);
      } finally {
        undoRetry = null;
      }
    })());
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
    // v0.3 (sync-004): "keep mine" for a restore conflict restores at the current revision.
    else if (conflict.local.kind === 'restore') r = alreadyRestored(await repo.restoreEvent(conflict.eventId, { operationId: newId(), expectedRevision: conflict.remote.revision }));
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
    if (online) await retryPendingUndos();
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
    dropCandidate();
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

  const sameConfig = (a: ConnectionConfig, b: ConnectionConfig) => a.mode === b.mode && (a.mode === 'demo' || a.serverUrl === b.serverUrl);

  function dropCandidate(): void {
    if (!candidate) return;
    const old = candidate;
    candidate = null;
    old.conn.close();
    dispatch({ type: 'pendingConnection', connection: null });
  }

  /** The pending connection signed in: it replaces the active one (whose server session and queue stay in that server's namespace in @synclife/sync). */
  async function commit(target: { conn: AppConnection; config: ConnectionConfig }): Promise<void> {
    if (candidate !== target) return;
    candidate = null;
    detach();
    current = null;
    conn.close();
    conn = target.conn;
    dispatch({ type: 'pendingConnection', connection: null });
    dispatch({ type: 'signedOutData' });
    publishConnection(target.config);
    await connect();
  }

  async function useConnection(given: ConnectionConfig): Promise<FormOutcome> {
    const normalised = normaliseConfig(given);
    if (!normalised.ok) return formError(normalised.error, { serverUrl: 'serverUrl' });
    const config = normalised.value;
    if (sameConfig(config, activeConfig)) {
      dropCandidate();
      return done;
    }
    if (candidate && sameConfig(config, candidate.config)) return done;
    const r = makeConnection(config);
    if (!r.ok) return formError(r.error, { serverUrl: 'serverUrl' });
    dropCandidate();
    const target = { conn: r.value, config };
    candidate = target;
    dispatch({ type: 'pendingConnection', connection: viewOf(target.conn, config) });
    // This device may still hold its own session for that server (kept when switching away):
    // then it is already signed in, and switching needs no new sign-in.
    const account = await target.conn.auth.currentAccount();
    if (candidate === target && account.ok && account.value) {
      await commit(target);
      return { ok: true, switched: true };
    }
    return done;
  }

  function cancelConnection(): void {
    dropCandidate();
  }

  async function afterAuth(r: Result<unknown>, fields: Record<string, string>): Promise<FormOutcome> {
    if (!r.ok) return formErrorOn(conn, r.error, fields);
    await connect();
    return done;
  }

  /** Sign-in or sign-up on the pending connection (if any): only success switches to it; failure changes nothing. */
  async function authenticate(call: (c: AppConnection) => Promise<Result<unknown>>, fields: Record<string, string>): Promise<FormOutcome> {
    const target = candidate;
    const c = target?.conn ?? conn;
    const r = await call(c);
    if (!r.ok) return formErrorOn(c, r.error, fields);
    if (target) {
      // Abandoned while the request was in flight: the active connection was never touched.
      if (candidate !== target) return done;
      await commit(target);
      return done;
    }
    await connect();
    return done;
  }

  /** ADR-020: `persist` is sent only where the platform can keep it protected (offersPersistentSignIn). */
  const persistFlag = (c: AppConnection, persist: boolean | undefined) => (persist && offersPersistentSignIn(deps.platform?.secureStorage?.protection, c) ? { persist: true } : {});

  async function signIn(email: string, password: string, persist?: boolean): Promise<FormOutcome> {
    const r = await authenticate((c) => c.auth.signIn({ email, password, ...persistFlag(c, persist) }), { email: 'email', password: 'password' });
    if (r.ok) dispatch({ type: 'sessionEnded', ended: null });
    return r;
  }

  async function signUp(displayName: string, email: string, password: string, persist?: boolean): Promise<FormOutcome> {
    const r = await authenticate((c) => c.auth.signUp({ displayName, email, password, ...persistFlag(c, persist) }), { displayName: 'displayName', email: 'email', password: 'password' });
    if (r.ok) dispatch({ type: 'sessionEnded', ended: null });
    return r;
  }

  async function signOut(): Promise<void> {
    const pending = current?.getSyncState().pendingOperations ?? 0;
    detach();
    current = null;
    const r = await conn.auth.signOut();
    // Nothing of a sign-in stays on this device: the client deleted its session, refresh token and
    // device key (ADR-020); clear() also removes any other saved sign-in (another server's, the demo's).
    await deps.platform?.secureStorage?.clear().catch(() => undefined);
    dispatch({ type: 'signedOutData' });
    dispatch({ type: 'account', status: 'signed-out', info: null, demoHousehold: false });
    dispatch({ type: 'sessionEnded', ended: null });
    if (!r.ok) toastError(r.error, 'load');
    else dispatch({ type: 'toast', message: pending ? `Signed out. ${pending} unsynced change${pending === 1 ? ' was' : 's were'} removed from this device.` : 'Signed out. This device’s copy of your calendars was removed.' });
  }

  async function createHousehold(name: string, workCalendarName: string): Promise<FormOutcome> {
    const r = await conn.pairing.createHousehold({ name: name.trim(), workCalendar: { name: workCalendarName.trim(), color: WORK_COLOURS.creator } });
    return afterAuth(r, { name: 'householdName', 'workCalendar.name': 'workCalendarName', workCalendar: 'workCalendarName' });
  }

  async function createInvite(): Promise<FormOutcome> {
    const r = await conn.pairing.createInvite({ ttlMinutes: 24 * 60 });
    if (!r.ok) return formErrorOn(conn, r.error);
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
    authConnection: () => candidate?.conn ?? conn,
    repo: () => current,
    rota,
    reader,
    ocrEngine: ocrEngine?.name ?? null,
    dispose: () => {
      generation++;
      detach();
      candidate?.conn.close();
      candidate = null;
      conn.close();
    },
    commands: {
      saveEvent,
      deleteEvent,
      undo,
      importRota,
      undoImport,
      renameCalendar,
      resolveConflict,
      dismissRejected,
      setOnline,
      simulateConflict,
      resetDemo,
      viewAs,
      useConnection,
      cancelConnection,
      signIn,
      signUp,
      signOut,
      createHousehold,
      createInvite,
      acceptInvite,
      refreshAccount,
      explain,
    },
  };
}

/** Server addresses are compared and stored in one normal form (parseServerUrl). */
function normaliseConfig(config: ConnectionConfig): Result<ConnectionConfig> {
  if (config.mode !== 'server') return ok({ mode: 'demo' });
  const url = parseServerUrl(config.serverUrl ?? '');
  return url.ok ? ok({ mode: 'server', serverUrl: url.value }) : url;
}
