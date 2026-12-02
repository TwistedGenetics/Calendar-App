// Page-side PWA support: service-worker registration, the update flow and the
// install prompt, exposed to the UI as one frozen object (window.synclifePwa,
// typed by SynclifePwa). The UI decides what to show; nothing here renders, so
// the approved appearance is unchanged. Browser APIs are injected for tests.
import { MESSAGE_GET_VERSION, MESSAGE_SKIP_WAITING } from './sw-logic';

export const PWA_GLOBAL = 'synclifePwa';
export const PWA_API_VERSION = 1;

export interface PwaState {
  /** Running as an installed app (standalone window or home-screen app). */
  standalone: boolean;
  /** Chromium offered an install prompt that promptInstall() can show. */
  installAvailable: boolean;
  /** iPhone/iPad have no install prompt: the UI can explain Share, then "Add to Home Screen". */
  manualInstallHint: 'ios-share-menu' | null;
  /** The app shell is cached: the app reloads without a network. */
  offlineReady: boolean;
  /** A new version is downloaded and waiting; applyUpdate() switches to it (the page reloads). */
  updateAvailable: boolean;
  serviceWorker: 'unsupported' | 'registering' | 'ready' | 'failed';
}

export type InstallOutcome = 'accepted' | 'dismissed' | 'unavailable';

/** What the UI may call. Every method is safe to call at any time, on any platform. */
export interface SynclifePwa {
  readonly apiVersion: number;
  getState(): PwaState;
  /** Calls the listener now and on every change; returns an unsubscribe function. Subscribing tells the
   * hook the UI shows its own install button, so Chromium's automatic install banner is suppressed. */
  subscribe(listener: (state: PwaState) => void): () => void;
  /** Shows the browser's install dialog (Chromium only, after a user gesture). */
  promptInstall(): Promise<InstallOutcome>;
  /** Activates the waiting version; the page reloads once it takes over. False when nothing waits. */
  applyUpdate(): Promise<boolean>;
  /** Asks the browser to look for a new version now (it also checks on navigation). */
  checkForUpdate(): Promise<void>;
  /** Version id of the shell serving this page, or null when no worker controls it. */
  shellVersion(): Promise<string | null>;
}

export interface InstallPromptEventLike {
  preventDefault(): void;
  prompt(): Promise<unknown>;
  readonly userChoice: Promise<{ outcome: string }>;
}

export interface WorkerLike {
  readonly state: string;
  postMessage(message: unknown, transfer?: unknown[]): void;
  addEventListener(type: 'statechange', listener: () => void): void;
}

export interface RegistrationLike {
  readonly installing: WorkerLike | null;
  readonly waiting: WorkerLike | null;
  readonly active: WorkerLike | null;
  update(): Promise<unknown>;
  addEventListener(type: 'updatefound', listener: () => void): void;
}

export interface ServiceWorkerContainerLike {
  readonly controller: WorkerLike | null;
  register(url: string, options: { scope: string; updateViaCache: 'none' }): Promise<RegistrationLike>;
  addEventListener(type: 'controllerchange', listener: () => void): void;
}

export interface MessagePortLike {
  onmessage: ((event: { data: unknown }) => void) | null;
  close(): void;
}

export interface PwaEnvironment {
  /** Undefined where service workers are unavailable (insecure origin, old browser, some web views). */
  serviceWorker?: ServiceWorkerContainerLike;
  onWindowEvent(type: 'beforeinstallprompt' | 'appinstalled', listener: (event: unknown) => void): void;
  isStandalone(): boolean;
  userAgent: string;
  maxTouchPoints: number;
  reload(): void;
  createChannel?(): { port1: MessagePortLike; port2: unknown };
  setTimer?(callback: () => void, ms: number): unknown;
}

export const SERVICE_WORKER_URL = './sw.js';
export const SERVICE_WORKER_SCOPE = './';

/** iPhone, iPod and iPad (iPadOS reports a Mac user agent with touch). */
export function isAppleMobile(userAgent: string, maxTouchPoints: number): boolean {
  return /\b(iPhone|iPad|iPod)\b/.test(userAgent) || (/\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1);
}

function isInstallPromptEvent(value: unknown): value is InstallPromptEventLike {
  const e = value as Partial<InstallPromptEventLike> | null;
  return typeof e === 'object' && e !== null && typeof e.prompt === 'function' && typeof e.preventDefault === 'function' && typeof e.userChoice === 'object';
}

export function createPwaController(env: PwaEnvironment): { api: SynclifePwa; start(): Promise<void> } {
  const listeners = new Set<(state: PwaState) => void>();
  let deferred: InstallPromptEventLike | null = null;
  let registration: RegistrationLike | null = null;
  let updateRequested = false;
  let reloading = false;
  let state: PwaState = {
    standalone: env.isStandalone(),
    installAvailable: false,
    manualInstallHint: null,
    offlineReady: false,
    updateAvailable: false,
    serviceWorker: env.serviceWorker ? 'registering' : 'unsupported',
  };

  const snapshot = (): PwaState => ({ ...state });
  const update = (patch: Partial<PwaState>): void => {
    const standalone = env.isStandalone();
    const next: PwaState = { ...state, ...patch, standalone };
    next.manualInstallHint = !standalone && isAppleMobile(env.userAgent, env.maxTouchPoints) ? 'ios-share-menu' : null;
    if (standalone) next.installAvailable = false;
    const changed = (Object.keys(next) as (keyof PwaState)[]).some((k) => next[k] !== state[k]);
    state = next;
    if (!changed) return;
    for (const listener of [...listeners]) {
      try {
        listener(snapshot());
      } catch {
        // A failing UI listener must not break the others or the update flow.
      }
    }
  };
  update({});

  env.onWindowEvent('beforeinstallprompt', (event) => {
    if (!isInstallPromptEvent(event)) return;
    // Only suppress the browser's own banner when the UI has said it shows an install button.
    if (listeners.size > 0) event.preventDefault();
    deferred = event;
    update({ installAvailable: true });
  });
  env.onWindowEvent('appinstalled', () => {
    deferred = null;
    update({ installAvailable: false });
  });

  const refreshFromRegistration = (): void => {
    const reg = registration;
    if (!reg) return;
    update({
      serviceWorker: 'ready',
      offlineReady: reg.active !== null,
      updateAvailable: reg.waiting !== null && env.serviceWorker?.controller != null,
    });
  };

  const watchWorker = (worker: WorkerLike | null): void => {
    worker?.addEventListener('statechange', refreshFromRegistration);
  };

  const api: SynclifePwa = {
    apiVersion: PWA_API_VERSION,
    getState: snapshot,
    subscribe(listener) {
      listeners.add(listener);
      try {
        listener(snapshot());
      } catch {
        // ignored, as above
      }
      return () => void listeners.delete(listener);
    },
    async promptInstall() {
      const event = deferred;
      if (!event) return 'unavailable';
      deferred = null; // a prompt event can be used once
      update({ installAvailable: false });
      try {
        await event.prompt();
        const choice = await event.userChoice;
        return choice.outcome === 'accepted' ? 'accepted' : 'dismissed';
      } catch {
        return 'unavailable';
      }
    },
    async applyUpdate() {
      const waiting = registration?.waiting;
      if (!waiting || !env.serviceWorker?.controller) return false;
      updateRequested = true;
      waiting.postMessage({ type: MESSAGE_SKIP_WAITING });
      return true;
    },
    async checkForUpdate() {
      try {
        await registration?.update();
      } catch {
        // Offline or server unavailable: try again later.
      }
      refreshFromRegistration();
    },
    shellVersion() {
      const controller = env.serviceWorker?.controller;
      if (!controller || !env.createChannel) return Promise.resolve(null);
      const { port1, port2 } = env.createChannel();
      return new Promise<string | null>((resolve) => {
        const done = (value: string | null) => {
          port1.onmessage = null;
          port1.close();
          resolve(value);
        };
        port1.onmessage = ({ data }) => {
          const version = (data as { version?: unknown } | null)?.version;
          done(typeof version === 'string' ? version : null);
        };
        env.setTimer?.(() => done(null), 2000);
        controller.postMessage({ type: MESSAGE_GET_VERSION }, [port2]);
      });
    },
  };

  async function start(): Promise<void> {
    const container = env.serviceWorker;
    if (!container) return;
    container.addEventListener('controllerchange', () => {
      // The first install also hands over control (clients.claim): only reload for an update the user accepted.
      if (updateRequested && !reloading) {
        reloading = true;
        env.reload();
        return;
      }
      refreshFromRegistration();
    });
    try {
      registration = await container.register(SERVICE_WORKER_URL, { scope: SERVICE_WORKER_SCOPE, updateViaCache: 'none' });
    } catch {
      update({ serviceWorker: 'failed' });
      return;
    }
    const reg = registration;
    reg.addEventListener('updatefound', () => {
      watchWorker(reg.installing);
      refreshFromRegistration();
    });
    watchWorker(reg.installing);
    watchWorker(reg.waiting);
    watchWorker(reg.active);
    refreshFromRegistration();
  }

  return { api: Object.freeze(api), start };
}

/** The real browser environment (only called in the page bundle). */
export function browserPwaEnvironment(win: Window = window): PwaEnvironment {
  const nav = win.navigator as Navigator & { standalone?: boolean };
  const supported = win.isSecureContext && 'serviceWorker' in nav;
  return {
    ...(supported ? { serviceWorker: nav.serviceWorker as unknown as ServiceWorkerContainerLike } : {}),
    onWindowEvent: (type, listener) => win.addEventListener(type, listener),
    isStandalone: () => win.matchMedia('(display-mode: standalone)').matches || nav.standalone === true,
    userAgent: nav.userAgent,
    maxTouchPoints: nav.maxTouchPoints ?? 0,
    reload: () => win.location.reload(),
    createChannel: () => {
      const channel = new MessageChannel();
      const port1: MessagePortLike = { onmessage: null, close: () => channel.port1.close() };
      channel.port1.onmessage = (event) => port1.onmessage?.({ data: event.data });
      return { port1, port2: channel.port2 };
    },
    setTimer: (callback, ms) => win.setTimeout(callback, ms),
  };
}

/** Exposes the API once, read-only, as window.synclifePwa. */
export function installPwaGlobal(target: object, api: SynclifePwa): void {
  if (Object.prototype.hasOwnProperty.call(target, PWA_GLOBAL)) return;
  Object.defineProperty(target, PWA_GLOBAL, { value: api, writable: false, configurable: false, enumerable: false });
}

/** Reads the hook from the page, if the PWA shell is present (it is absent in Electron and Capacitor). */
export function getSynclifePwa(globalObject: object = globalThis): SynclifePwa | undefined {
  const candidate = (globalObject as Record<string, unknown>)[PWA_GLOBAL] as Partial<SynclifePwa> | undefined;
  return candidate && candidate.apiVersion === PWA_API_VERSION && typeof candidate.subscribe === 'function' ? (candidate as SynclifePwa) : undefined;
}
