// UI state. Calendar data comes ONLY from the repository of the signed-in household
// (contract RepositoryAdapterV2 through services/connection.ts): the store keeps the
// adapter's contract records and derives the view models the components render
// (src/model/mapping.ts). Every write goes through the controller's commands
// (state/controller.ts) with an operation ID and expected revision. Accounts and
// pairing go through the contract AuthAdapter / PairingAdapter. A small set of
// viewer preferences is kept in localStorage (wrapped in try/catch); tokens never are.
import { createContext, useContext, useEffect, useMemo, useReducer, useRef, type Dispatch, type ReactNode } from 'react';
import type { AccountInfo, Calendar, CalendarEvent, ConflictRecord, ImportReceipt, LocalDate, PlatformServices, Session, SyncState } from '@synclife/contracts';
import { createDefaultPlatform } from '@synclife/platform';
import { addDays, addMonths, dateKey, startOfDay } from '../domain/dates';
import type { CalEvent, CalendarDef, CalendarId, Route, TextSize, ThemePref, TogetherSettings, UserId, ViewMode } from '../domain/types';
import type { Coverage } from '../domain/together';
import type { ImportCounts } from '../domain/rota';
import type { RotaImportAdapter } from '@synclife/rota-import';
import { DEFAULT_CALENDARS, DEFAULT_TOGETHER, DEMO_USER_IDS, demoCoverage } from '../data/demo';
import { buildHouseholdIndex, demoHouseholdIndex, type HouseholdIndex } from '../model/household';
import { toViewCalendar, toViewEvents } from '../model/mapping';
import { eventLabel } from '../model/labels';
import { engine } from '../services/engine';
import { createController, type Commands } from './controller';
import { readThemePref, writeThemePref } from '../theme/preference';
import { DEMO_LABEL, type AccountStatus, type ConnectionConfig, type ConnectionMode, type ConnectionProblem } from '../services/connection';

export interface PrivacySettings {
  deleteRotaImages: boolean;
  hidePushDetails: boolean;
  shiftChangeAlerts: boolean;
  clashWarnings: boolean;
}

/** Event editor contents (local wall-clock values). */
export interface EditorDraft {
  /** Contract event id when editing an existing event. */
  id?: string;
  /** Record the editor was opened from (optimistic concurrency base). */
  base?: CalendarEvent;
  calendarId: CalendarId;
  title: string;
  allDay: boolean;
  date: Date;
  startMinutes: number;
  endMinutes: number;
  location: string;
  notes: string;
  /** Work calendars: work or leave (ISS-049). Absent for events whose kind the editor doesn't change. */
  kind?: 'work' | 'leave';
  /** v0.3: all-day leave replaces work on those dates, as confirmed by the owner (ISS-060). */
  leaveCoversWork?: boolean;
}

export type Dialog =
  | { kind: 'event'; id: string }
  | { kind: 'editor'; draft: EditorDraft }
  /** `base`: the version the local change was made against, when known (shows who changed what). */
  | { kind: 'conflict'; conflict: ConflictRecord; base?: CalendarEvent }
  /** Changes the server refused (SyncState.rejected). */
  | { kind: 'rejected' }
  | null;

export interface ImportBatch {
  /** WriteBatch id of the applied import (the DraftBatch's batchId). */
  id: string;
  calendarId: CalendarId;
  counts: ImportCounts;
  /** Number of new events the import created. */
  addedCount: number;
  /** From @synclife/rota-import approve(): what was applied and its revision-aware inverse. */
  receipt: ImportReceipt;
  at: Date;
  undone: boolean;
  previousCoverage: Coverage;
  /**
   * Every event the import touched, as it was just before (null: the import created it).
   * Undo is checked against this before saying the calendar is "back as it was" (ISS-031).
   */
  before: Record<string, CalendarEvent | null>;
  /** Undo was asked for while offline: it waits, with this operation ID, and runs on reconnect. */
  undoPending?: boolean;
  undoOperationId?: string;
}

export type UndoAction = { kind: 'restore'; events: CalendarEvent[] } | { kind: 'undoImport'; id: string };

export interface Toast {
  id: number;
  message: string;
  undo?: UndoAction;
  tone?: 'error';
}

const INITIAL_SYNC: SyncState = { status: 'online', pendingOperations: 0, conflicts: [] };

export interface AccountView {
  /** 'unknown' until the connection has answered for the first time. */
  status: AccountStatus | 'unknown';
  info: AccountInfo | null;
  /** The household is the seeded synthetic demo household (demo samples and coverage apply). */
  demoHousehold: boolean;
  /** Invite code created on this device, shown once. */
  invite: { code: string; expiresAt: string } | null;
}

export interface ConnectionView {
  mode: ConnectionMode;
  label: string;
  serverUrl: string | null;
}

/** Sign-in screens opened on purpose while the account flow would not otherwise show. */
export type AuthScreen = 'choose' | 'sign-in' | 'create-account';

export interface State {
  now: Date;
  /** Presentation slot of the signed-in member (first member of the household -> 'jamie'). */
  currentUser: UserId;
  account: AccountView;
  /** The connection in use: its household stays active until a sign-in elsewhere succeeds (ISS-030). */
  connection: ConnectionView;
  /** A connection chosen on "Connect to" that is not signed in yet (sign-in and create-account use it). */
  pendingConnection: ConnectionView | null;
  /** Household server mode: why sync is offline (device offline or server unreachable), for the status badge. */
  connectionProblem: ConnectionProblem | null;
  authScreen: AuthScreen | null;
  /**
   * The session on this device ended (expired or revoked) while this account was in use: sign-in
   * says so, and that changes waiting on this device are kept for this account (ISS-058).
   */
  /** `removed`: the server ended it because this member is no longer in the household (membership_revoked). */
  sessionEnded: { name: string; pending: number; removed?: boolean } | null;
  /** True until the adapter has answered for the first time. */
  loading: boolean;
  household: HouseholdIndex;
  /** Contract records from the adapter, by event id (tombstones included). */
  records: Record<string, CalendarEvent>;
  contractCalendars: Calendar[];
  /** View models (derived). */
  calendars: Record<CalendarId, CalendarDef>;
  events: CalEvent[];
  sync: SyncState;
  /** ADR-021: days deleted entries are kept (Session.retention); null when the server does not say. */
  retentionDays: number | null;
  coverage: Coverage;
  route: Route;
  view: ViewMode;
  cursor: Date;
  search: string;
  theme: ThemePref;
  textSize: TextSize;
  defaultView: ViewMode;
  together: TogetherSettings;
  privacy: PrivacySettings;
  dialog: Dialog;
  toast: Toast | null;
  imports: ImportBatch[];
  /** First-launch welcome screen (mobile) has been dismissed. */
  welcomed: boolean;
  /**
   * Together Time suggestion cursor: the suggestion shown in the month grid, the
   * right rail and the Availability screen is the first engine window ending after
   * this instant (null = from now). "Find Next" moves it past the current window.
   */
  suggestionFrom: Date | null;
  /** The sample notifications have been opened (hides the bell's dot). */
  notificationsSeen: boolean;
}

export type Action =
  | { type: 'tick'; now: Date }
  | { type: 'navigate'; route: Route }
  | { type: 'setView'; view: ViewMode }
  | { type: 'setCursor'; date: Date }
  | { type: 'step'; dir: 1 | -1 }
  | { type: 'today' }
  | { type: 'setSearch'; value: string }
  | { type: 'toggleCalendar'; id: CalendarId }
  | { type: 'setCalendarColour'; id: CalendarId; colour: string }
  | { type: 'setUser'; user: UserId }
  | { type: 'setTheme'; theme: ThemePref }
  | { type: 'setTextSize'; size: TextSize }
  | { type: 'setDefaultView'; view: ViewMode }
  | { type: 'setTogether'; patch: Partial<TogetherSettings> }
  | { type: 'setPrivacy'; patch: Partial<PrivacySettings> }
  | { type: 'openDialog'; dialog: Dialog }
  | { type: 'loaded'; session: Session; calendars: Calendar[]; events: CalendarEvent[]; sync: SyncState }
  | { type: 'loadFailed' }
  /** Authoritative changes delivered by the adapter (subscription or pull): replace. */
  | { type: 'changes'; events: CalendarEvent[]; calendars: Calendar[] }
  /** Results returned by our own writes: applied unless a newer revision is already known. */
  | { type: 'writeResult'; events: CalendarEvent[] }
  | { type: 'syncState'; sync: SyncState }
  | { type: 'importApplied'; batch: ImportBatch; coverageUntil: LocalDate | null }
  /** `message`: what the toast may truthfully say (back as it was, or what did not come back). */
  | { type: 'importUndone'; id: string; message: string; exact: boolean }
  | { type: 'importUndoPending'; id: string; operationId: string }
  /** The waiting undo was refused (for example a conflict): nothing is waiting any more. */
  | { type: 'importUndoCleared'; id: string }
  | { type: 'toast'; message: string; undo?: UndoAction; tone?: 'error' }
  | { type: 'dismissToast' }
  | { type: 'welcome' }
  | { type: 'setSuggestionFrom'; at: Date | null }
  | { type: 'seenNotifications' }
  | { type: 'resetDemo' }
  | { type: 'connection'; connection: ConnectionView }
  | { type: 'pendingConnection'; connection: ConnectionView | null }
  | { type: 'sessionEnded'; ended: { name: string; pending: number; removed?: boolean } | null }
  | { type: 'connectionProblem'; problem: ConnectionProblem | null }
  | { type: 'account'; status: AccountStatus; info: AccountInfo | null; demoHousehold: boolean }
  | { type: 'invite'; invite: { code: string; expiresAt: string } }
  | { type: 'showAuth'; screen: AuthScreen | null }
  /** Signed out, or no paired household yet: drop every record of the previous household. */
  | { type: 'signedOutData' };

const PREFS_KEY = 'synclife.prototype.prefs.v1';

interface StoredPrefs {
  currentUser?: UserId;
  /** How this device reaches its household (no secrets: the token lives in secure storage). */
  connection?: ConnectionConfig;
  textSize?: TextSize;
  defaultView?: ViewMode;
  together?: TogetherSettings;
  privacy?: PrivacySettings;
  welcomed?: boolean;
  /** Per-device viewer preferences only. Calendar names are shared data and live in the repository. */
  calendars?: Partial<Record<CalendarId, Partial<Pick<CalendarDef, 'colour' | 'visible'>>>>;
}

function readPrefs(): StoredPrefs {
  try {
    const raw = globalThis.localStorage?.getItem(PREFS_KEY);
    return raw ? (JSON.parse(raw) as StoredPrefs) : {};
  } catch {
    return {};
  }
}

function writePrefs(state: State) {
  const prefs: StoredPrefs = {
    currentUser: state.currentUser,
    connection: state.connection.mode === 'server' && state.connection.serverUrl ? { mode: 'server', serverUrl: state.connection.serverUrl } : { mode: 'demo' },
    textSize: state.textSize,
    defaultView: state.defaultView,
    together: state.together,
    privacy: state.privacy,
    welcomed: state.welcomed,
    calendars: Object.fromEntries(Object.values(state.calendars).map((c) => [c.id, { colour: c.colour, visible: c.visible }])),
  };
  try {
    globalThis.localStorage?.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* storage unavailable (private mode / embedded preview) - preferences stay in memory */
  }
}

export const DEFAULT_PRIVACY: PrivacySettings = {
  deleteRotaImages: true,
  hidePushDetails: true,
  shiftChangeAlerts: false,
  clashWarnings: true,
};

const VIEWS: ViewMode[] = ['month', 'week', 'day', 'agenda'];
const ROUTES: Route[] = ['calendar', 'together', 'rota', 'availability', 'calendars', 'settings'];
const USERS: UserId[] = ['jamie', 'sam'];

export function parseHash(hash: string): { route?: Route; view?: ViewMode } {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const route = ROUTES.find((r) => r === parts[0]);
  const view = VIEWS.find((v) => v === parts[1]);
  return { route, view };
}

export function initialState(now: Date, hash = '', ignoreStored = false): State {
  const prefs = ignoreStored ? {} : readPrefs();
  const calendars = structuredClone(DEFAULT_CALENDARS);
  const savedCalendars = prefs.calendars ?? {};
  for (const id of Object.keys(calendars) as CalendarId[]) {
    const saved = savedCalendars[id];
    if (!saved) continue;
    if (typeof saved.colour === 'string' && /^#[0-9a-f]{6}$/i.test(saved.colour)) calendars[id].colour = saved.colour.toUpperCase();
    if (typeof saved.visible === 'boolean') calendars[id].visible = saved.visible;
  }
  const fromHash = parseHash(hash);
  const defaultView = prefs.defaultView ?? 'month';
  const currentUser = USERS.includes(prefs.currentUser as UserId) ? (prefs.currentUser as UserId) : 'jamie';
  return {
    now,
    currentUser,
    account: { status: 'unknown', info: null, demoHousehold: false, invite: null },
    connection: { mode: 'demo', label: DEMO_LABEL, serverUrl: null },
    pendingConnection: null,
    connectionProblem: null,
    authScreen: null,
    sessionEnded: null,
    loading: true,
    household: demoHouseholdIndex(DEMO_USER_IDS[currentUser]),
    records: {},
    contractCalendars: [],
    calendars,
    events: [],
    sync: INITIAL_SYNC,
    retentionDays: null,
    coverage: demoCoverage(now),
    route: fromHash.route ?? 'calendar',
    view: fromHash.view ?? defaultView,
    cursor: startOfDay(now),
    search: '',
    theme: ignoreStored ? 'system' : readThemePref(),
    textSize: prefs.textSize ?? 'standard',
    defaultView,
    together: { ...DEFAULT_TOGETHER, ...prefs.together },
    privacy: { ...DEFAULT_PRIVACY, ...prefs.privacy },
    dialog: null,
    toast: null,
    imports: [],
    welcomed: prefs.welcomed === true,
    suggestionFrom: null,
    notificationsSeen: false,
  };
}

/** Re-derives view events after the contract records change. */
function withRecords(state: State, records: Record<string, CalendarEvent>): State {
  return { ...state, records, events: toViewEvents(Object.values(records), state.household, state.now, engine) };
}

/** Re-derives view calendars after contract calendars change, keeping per-device colour and visibility. */
function withCalendars(state: State, incoming: Calendar[], household = state.household): State {
  const byId = new Map(state.contractCalendars.map((c) => [c.id, c]));
  for (const c of incoming) byId.set(c.id, c);
  const contractCalendars = [...byId.values()];
  const calendars = { ...state.calendars };
  for (const c of contractCalendars) {
    const slot = household.calendarSlots[c.id];
    if (!slot) continue;
    const view = toViewCalendar(c, household, state.calendars[slot]);
    if (view) calendars[slot] = view;
  }
  return { ...state, household, contractCalendars, calendars };
}

/**
 * Rota coverage for a household other than the demo: a member's rota is known up to
 * the last day of their own rota imports; with none, every day is unknown (never
 * assumed free).
 */
export function coverageFromRecords(events: CalendarEvent[], household: HouseholdIndex, now: Date): Coverage {
  const yesterday = dateKey(addDays(startOfDay(now), -1));
  const coverage: Coverage = { jamie: yesterday, sam: yesterday };
  for (const e of events) {
    if (e.deletedAt || e.source?.type !== 'rota-import') continue;
    const slot = household.calendarSlots[e.calendarId];
    const owner = slot === 'jamie-work' ? 'jamie' : slot === 'sam-work' ? 'sam' : null;
    if (!owner) continue;
    const day = e.timing === 'all-day' ? e.startDate : dateKey(new Date(e.start));
    if (day > (coverage[owner] ?? '')) coverage[owner] = day;
  }
  return coverage;
}

let toastSeq = 0;

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'tick':
      return { ...state, now: action.now };
    case 'navigate':
      return { ...state, route: action.route, dialog: null };
    case 'setView':
      return { ...state, view: action.view, route: 'calendar' };
    case 'setCursor':
      return { ...state, cursor: startOfDay(action.date) };
    case 'step': {
      const c = state.cursor;
      const next =
        state.view === 'month'
          ? addMonths(c, action.dir)
          : state.view === 'week'
            ? addDays(c, 7 * action.dir)
            : state.view === 'day'
              ? addDays(c, action.dir)
              : addDays(c, 14 * action.dir);
      return { ...state, cursor: next };
    }
    case 'today':
      return { ...state, cursor: startOfDay(state.now) };
    case 'setSearch':
      return { ...state, search: action.value };
    case 'toggleCalendar': {
      const cal = state.calendars[action.id];
      return { ...state, calendars: { ...state.calendars, [action.id]: { ...cal, visible: !cal.visible } } };
    }
    case 'setCalendarColour': {
      const cal = state.calendars[action.id];
      return { ...state, calendars: { ...state.calendars, [action.id]: { ...cal, colour: action.colour.toUpperCase() } } };
    }
    case 'setUser':
      return { ...state, currentUser: action.user, dialog: null };
    case 'setTheme':
      return { ...state, theme: action.theme };
    case 'setTextSize':
      return { ...state, textSize: action.size };
    case 'setDefaultView':
      return { ...state, defaultView: action.view };
    case 'setTogether':
      return { ...state, together: { ...state.together, ...action.patch } };
    case 'setPrivacy':
      return { ...state, privacy: { ...state.privacy, ...action.patch } };
    case 'openDialog':
      return { ...state, dialog: action.dialog };
    case 'loaded': {
      const household = buildHouseholdIndex(action.session, action.calendars);
      const withCals = withCalendars({ ...state, contractCalendars: [] }, action.calendars, household);
      const records = Object.fromEntries(action.events.map((e) => [e.id, e]));
      const currentUser = household.userSlots[action.session.userId] ?? state.currentUser;
      const coverage = state.account.demoHousehold ? state.coverage : coverageFromRecords(action.events, household, state.now);
      return { ...withRecords({ ...withCals, currentUser, coverage }, records), loading: false, sync: action.sync, retentionDays: action.session.retention?.deletedEventDays ?? null };
    }
    case 'loadFailed':
      return { ...state, loading: false };
    case 'changes': {
      if (action.events.length === 0 && action.calendars.length === 0) return state;
      const next = action.calendars.length ? withCalendars(state, action.calendars) : state;
      if (action.events.length === 0) return withRecords(next, next.records);
      const records = { ...next.records };
      for (const e of action.events) records[e.id] = e;
      return withRecords(next, records);
    }
    case 'writeResult': {
      const records = { ...state.records };
      let changed = false;
      for (const e of action.events) {
        const known = records[e.id];
        if (!known || e.revision >= known.revision) {
          records[e.id] = e;
          changed = true;
        }
      }
      return changed ? withRecords(state, records) : state;
    }
    case 'syncState':
      return { ...state, sync: action.sync };
    case 'importApplied': {
      const owner = state.calendars[action.batch.calendarId].ownerId;
      const known = owner ? state.coverage[owner] : null;
      const coverage =
        owner && action.coverageUntil && known !== null && action.coverageUntil > known ? { ...state.coverage, [owner]: action.coverageUntil } : state.coverage;
      return { ...state, coverage, imports: [action.batch, ...state.imports] };
    }
    case 'importUndone': {
      const batch = state.imports.find((b) => b.id === action.id);
      if (!batch || batch.undone) return state;
      return {
        ...state,
        coverage: batch.previousCoverage,
        imports: state.imports.map((b) => (b.id === action.id ? { ...b, undone: true, undoPending: false } : b)),
        toast: { id: ++toastSeq, message: action.message, ...(action.exact ? {} : { tone: 'error' as const }) },
      };
    }
    case 'importUndoPending':
      return { ...state, imports: state.imports.map((b) => (b.id === action.id ? { ...b, undoPending: true, undoOperationId: action.operationId } : b)) };
    case 'importUndoCleared':
      return { ...state, imports: state.imports.map((b) => (b.id === action.id ? { ...b, undoPending: false } : b)) };
    case 'toast':
      return { ...state, toast: { id: ++toastSeq, message: action.message, undo: action.undo, tone: action.tone } };
    case 'dismissToast':
      return { ...state, toast: null };
    case 'welcome':
      return { ...state, welcomed: true };
    case 'setSuggestionFrom':
      return { ...state, suggestionFrom: action.at };
    case 'seenNotifications':
      return { ...state, notificationsSeen: true };
    case 'connection':
      return { ...state, connection: action.connection, connectionProblem: null };
    case 'pendingConnection':
      return { ...state, pendingConnection: action.connection };
    case 'sessionEnded':
      return { ...state, sessionEnded: action.ended, ...(action.ended ? { authScreen: 'sign-in' as const } : {}) };
    case 'connectionProblem':
      return state.connectionProblem === action.problem ? state : { ...state, connectionProblem: action.problem };
    case 'account': {
      const sameAccount = state.account.info?.userId === action.info?.userId && state.account.info?.householdId === action.info?.householdId;
      const base = sameAccount ? state : reducer(state, { type: 'signedOutData' });
      return {
        ...base,
        account: { status: action.status, info: action.info, demoHousehold: action.demoHousehold, invite: sameAccount && action.status === 'waiting-for-partner' ? state.account.invite : null },
        // Explicitly opened sign-in screens stay open while signed out; reaching a household closes them.
        authScreen: action.status === 'signed-out' ? state.authScreen : null,
        // Data for a newly signed-in household is still loading; without a household there is nothing to load.
        loading: action.status === 'ready' ? (sameAccount ? state.loading : true) : false,
        coverage: action.demoHousehold ? (state.account.demoHousehold && sameAccount ? state.coverage : demoCoverage(state.now)) : state.coverage,
      };
    }
    case 'invite':
      return { ...state, account: { ...state.account, invite: action.invite } };
    case 'showAuth':
      return { ...state, authScreen: action.screen, welcomed: true };
    case 'signedOutData':
      return {
        ...state,
        records: {},
        events: [],
        contractCalendars: [],
        imports: [],
        dialog: null,
        sync: INITIAL_SYNC,
        suggestionFrom: null,
        route: state.route === 'settings' ? 'settings' : 'calendar',
      };
    case 'resetDemo': {
      try {
        globalThis.localStorage?.removeItem(PREFS_KEY);
      } catch {
        /* ignore */
      }
      return { ...initialState(state.now, '', true), theme: state.theme, welcomed: true, route: state.route, connection: state.connection, toast: { id: ++toastSeq, message: 'Demo data and preferences reset.' } };
    }
  }
}

interface StoreValue {
  state: State;
  dispatch: Dispatch<Action>;
  commands: Commands;
  /** Camera, files, secure storage and notifications for this runtime (contract PlatformServices). */
  platform: PlatformServices;
  connection: () => import('../services/connection').AppConnection;
  /** The connection sign-in and create-account use: the pending one, else the active one. */
  authConnection: () => import('../services/connection').AppConnection;
  /** The real rota import pipeline (extract, reviseDraft, compare; approve/undo go through commands). */
  rota: RotaImportAdapter;
  /** Reads a rota on this device with cancel, time-out and typed failures (services/rotaReader.ts). */
  reader: import('../services/rotaReader').RotaReader;
  /** Name of the on-device OCR engine, or null when photos cannot be read here. */
  ocrEngine: string | null;
}

const StoreContext = createContext<StoreValue | null>(null);

export function StoreProvider({ children, platform: given }: { children: ReactNode; platform?: PlatformServices }) {
  const [state, dispatch] = useReducer(reducer, undefined, () =>
    initialState(new Date(), typeof location !== 'undefined' ? location.hash : ''),
  );
  const stateRef = useRef(state);
  stateRef.current = state;
  const platform = useMemo(() => given ?? createDefaultPlatform(), [given]);
  const controller = useMemo(() => createController({ dispatch, getState: () => stateRef.current, platform }), [platform]);

  // Open this device's connection once: the demo signs in as the remembered member;
  // a household server needs its own sign-in (tokens stay in secure storage).
  useEffect(() => {
    const prefs = readPrefs();
    void controller.start(prefs.connection?.mode === 'server' ? prefs.connection : { mode: 'demo' }, stateRef.current.currentUser);
    return () => controller.dispose();
  }, [controller]);

  // Keep "now" fresh for the current-time line and upcoming lists.
  useEffect(() => {
    const t = setInterval(() => dispatch({ type: 'tick', now: new Date() }), 60_000);
    return () => clearInterval(t);
  }, []);

  // Persist viewer preferences only.
  useEffect(() => {
    writePrefs(state);
  }, [state.currentUser, state.connection, state.textSize, state.defaultView, state.together, state.privacy, state.calendars, state.welcomed]); // eslint-disable-line react-hooks/exhaustive-deps

  // The theme belongs to this device (its own key): sign-out and demo reset keep it.
  useEffect(() => {
    writeThemePref(state.theme);
  }, [state.theme]);

  // Hash routing (#/calendar/week, #/together, ...).
  useEffect(() => {
    const target = state.route === 'calendar' ? `#/calendar/${state.view}` : `#/${state.route}`;
    try {
      if (location.hash !== target) history.replaceState(null, '', target);
    } catch {
      /* sandboxed or embedded webviews may block history access; routing still works in memory */
    }
  }, [state.route, state.view]);
  useEffect(() => {
    const onHash = () => {
      const { route, view } = parseHash(location.hash);
      if (view) dispatch({ type: 'setView', view });
      else if (route) dispatch({ type: 'navigate', route });
    };
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);

  const value = useMemo(
    () => ({ state, dispatch, commands: controller.commands, platform, connection: controller.connection, authConnection: controller.authConnection, rota: controller.rota, reader: controller.reader, ocrEngine: controller.ocrEngine }),
    [state, controller, platform],
  );
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore must be used inside StoreProvider');
  return ctx;
}

/** Events from visible calendars matching the search box (title, on-screen label or location). */
export function useVisibleEvents(): CalEvent[] {
  const { state } = useStore();
  return useMemo(() => {
    const q = state.search.trim().toLowerCase();
    return state.events.filter((e) => {
      const cal = state.calendars[e.calendarId];
      if (!cal.visible) return false;
      if (!q) return true;
      const label = eventLabel(e, cal, state.household.members).list.toLowerCase();
      return e.title.toLowerCase().includes(q) || label.includes(q) || (e.location ?? '').toLowerCase().includes(q);
    });
  }, [state.events, state.calendars, state.search, state.household]);
}
