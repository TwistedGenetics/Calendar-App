// In-memory prototype state. No network, no database. A small set of viewer
// preferences is kept in localStorage (wrapped in try/catch); events are rebuilt
// from synthetic fixtures on every load.
import { createContext, useContext, useEffect, useMemo, useReducer, type Dispatch, type ReactNode } from 'react';
import { addDays, addMonths, startOfDay } from '../domain/dates';
import type {
  CalEvent,
  CalendarDef,
  CalendarId,
  Route,
  TextSize,
  ThemePref,
  TogetherSettings,
  UserId,
  ViewMode,
} from '../domain/types';
import type { Coverage } from '../domain/together';
import { buildDemoEvents, DEFAULT_CALENDARS, DEFAULT_TOGETHER, demoCoverage } from '../data/demo';

export interface PrivacySettings {
  deleteRotaImages: boolean;
  hidePushDetails: boolean;
  shiftChangeAlerts: boolean;
  clashWarnings: boolean;
}

export interface EventDraft {
  id?: string;
  calendarId: CalendarId;
  title: string;
  allDay: boolean;
  date: Date;
  startMinutes: number;
  endMinutes: number;
  location: string;
  notes: string;
}

export type Dialog = { kind: 'event'; id: string } | { kind: 'editor'; draft: EventDraft } | null;

export interface ImportBatch {
  id: string;
  calendarId: CalendarId;
  added: CalEvent[];
  removed: CalEvent[];
  at: Date;
  undone: boolean;
  previousCoverage: Coverage;
}

export interface Toast {
  id: number;
  message: string;
  undo?: Action;
}

export interface State {
  now: Date;
  currentUser: UserId;
  calendars: Record<CalendarId, CalendarDef>;
  events: CalEvent[];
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
  | { type: 'renameCalendar'; id: CalendarId; name: string }
  | { type: 'setUser'; user: UserId }
  | { type: 'setTheme'; theme: ThemePref }
  | { type: 'setTextSize'; size: TextSize }
  | { type: 'setDefaultView'; view: ViewMode }
  | { type: 'setTogether'; patch: Partial<TogetherSettings> }
  | { type: 'setPrivacy'; patch: Partial<PrivacySettings> }
  | { type: 'openDialog'; dialog: Dialog }
  | { type: 'saveEvent'; event: CalEvent }
  | { type: 'deleteEvent'; id: string }
  | { type: 'restoreEvents'; events: CalEvent[] }
  | { type: 'applyImport'; batch: ImportBatch; coverageUntil: Date | null }
  | { type: 'undoImport'; id: string }
  | { type: 'toast'; message: string; undo?: Action }
  | { type: 'dismissToast' }
  | { type: 'resetDemo' };

const PREFS_KEY = 'synclife.prototype.prefs.v1';

interface StoredPrefs {
  currentUser?: UserId;
  theme?: ThemePref;
  textSize?: TextSize;
  defaultView?: ViewMode;
  together?: TogetherSettings;
  privacy?: PrivacySettings;
  calendars?: Partial<Record<CalendarId, Pick<CalendarDef, 'colour' | 'visible' | 'name'>>>;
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
    theme: state.theme,
    textSize: state.textSize,
    defaultView: state.defaultView,
    together: state.together,
    privacy: state.privacy,
    calendars: Object.fromEntries(
      Object.values(state.calendars).map((c) => [c.id, { colour: c.colour, visible: c.visible, name: c.name }]),
    ),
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
const ROUTES: Route[] = ['calendar', 'together', 'rota', 'calendars', 'settings'];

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
    if (typeof saved.colour === 'string' && /^#[0-9a-f]{6}$/i.test(saved.colour)) calendars[id].colour = saved.colour;
    if (typeof saved.visible === 'boolean') calendars[id].visible = saved.visible;
    if (typeof saved.name === 'string' && saved.name.trim()) calendars[id].name = saved.name.slice(0, 40);
  }
  const fromHash = parseHash(hash);
  const defaultView = prefs.defaultView ?? 'month';
  return {
    now,
    currentUser: prefs.currentUser ?? 'jamie',
    calendars,
    events: buildDemoEvents(now),
    coverage: demoCoverage(now),
    route: fromHash.route ?? 'calendar',
    view: fromHash.view ?? defaultView,
    cursor: startOfDay(now),
    search: '',
    theme: prefs.theme ?? 'system',
    textSize: prefs.textSize ?? 'standard',
    defaultView,
    together: { ...DEFAULT_TOGETHER, ...prefs.together },
    privacy: { ...DEFAULT_PRIVACY, ...prefs.privacy },
    dialog: null,
    toast: null,
    imports: [],
  };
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
    case 'renameCalendar': {
      const cal = state.calendars[action.id];
      const name = action.name.trim().slice(0, 40) || cal.name;
      return { ...state, calendars: { ...state.calendars, [action.id]: { ...cal, name } } };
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
    case 'saveEvent': {
      const exists = state.events.some((e) => e.id === action.event.id);
      const events = exists
        ? state.events.map((e) => (e.id === action.event.id ? action.event : e))
        : [...state.events, action.event];
      return { ...state, events: events.sort((a, b) => a.start.getTime() - b.start.getTime()), dialog: null };
    }
    case 'deleteEvent': {
      const victim = state.events.find((e) => e.id === action.id);
      if (!victim) return state;
      return {
        ...state,
        events: state.events.filter((e) => e.id !== action.id),
        dialog: null,
        toast: { id: ++toastSeq, message: `Deleted “${victim.title}”`, undo: { type: 'restoreEvents', events: [victim] } },
      };
    }
    case 'restoreEvents': {
      const ids = new Set(state.events.map((e) => e.id));
      const restored = action.events.filter((e) => !ids.has(e.id));
      return {
        ...state,
        events: [...state.events, ...restored].sort((a, b) => a.start.getTime() - b.start.getTime()),
        toast: null,
      };
    }
    case 'applyImport': {
      const removeIds = new Set(action.batch.removed.map((e) => e.id));
      const events = [...state.events.filter((e) => !removeIds.has(e.id)), ...action.batch.added].sort(
        (a, b) => a.start.getTime() - b.start.getTime(),
      );
      const owner = state.calendars[action.batch.calendarId].ownerId;
      const coverage =
        owner && action.coverageUntil && state.coverage[owner] !== null && action.coverageUntil > (state.coverage[owner] ?? 0)
          ? { ...state.coverage, [owner]: action.coverageUntil }
          : state.coverage;
      return { ...state, events, coverage, imports: [action.batch, ...state.imports] };
    }
    case 'undoImport': {
      const batch = state.imports.find((b) => b.id === action.id);
      if (!batch || batch.undone) return state;
      const addedIds = new Set(batch.added.map((e) => e.id));
      const events = [...state.events.filter((e) => !addedIds.has(e.id)), ...batch.removed].sort(
        (a, b) => a.start.getTime() - b.start.getTime(),
      );
      return {
        ...state,
        events,
        coverage: batch.previousCoverage,
        imports: state.imports.map((b) => (b.id === action.id ? { ...b, undone: true } : b)),
        toast: { id: ++toastSeq, message: 'Import undone. Your calendar is back as it was.' },
      };
    }
    case 'toast':
      return { ...state, toast: { id: ++toastSeq, message: action.message, undo: action.undo } };
    case 'dismissToast':
      return { ...state, toast: null };
    case 'resetDemo': {
      try {
        globalThis.localStorage?.removeItem(PREFS_KEY);
      } catch {
        /* ignore */
      }
      return { ...initialState(state.now, '', true), route: state.route, toast: { id: ++toastSeq, message: 'Demo data and preferences reset.' } };
    }
  }
}

interface StoreValue {
  state: State;
  dispatch: Dispatch<Action>;
}

const StoreContext = createContext<StoreValue | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, () =>
    initialState(new Date(), typeof location !== 'undefined' ? location.hash : ''),
  );

  // Keep "now" fresh for the current-time line and upcoming lists.
  useEffect(() => {
    const t = setInterval(() => dispatch({ type: 'tick', now: new Date() }), 60_000);
    return () => clearInterval(t);
  }, []);

  // Persist viewer preferences only.
  useEffect(() => {
    writePrefs(state);
  }, [state.currentUser, state.theme, state.textSize, state.defaultView, state.together, state.privacy, state.calendars]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const value = useMemo(() => ({ state, dispatch }), [state]);
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore must be used inside StoreProvider');
  return ctx;
}

/** Events from visible calendars matching the search box. */
export function useVisibleEvents(): CalEvent[] {
  const { state } = useStore();
  return useMemo(() => {
    const q = state.search.trim().toLowerCase();
    return state.events.filter(
      (e) =>
        state.calendars[e.calendarId].visible &&
        (!q || e.title.toLowerCase().includes(q) || (e.location ?? '').toLowerCase().includes(q)),
    );
  }, [state.events, state.calendars, state.search]);
}
