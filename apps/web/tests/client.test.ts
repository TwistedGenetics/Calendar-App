// Page-side hook (window.synclifePwa) with fake service-worker and window APIs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createPwaController,
  getSynclifePwa,
  installPwaGlobal,
  isAppleMobile,
  PWA_GLOBAL,
  type MessagePortLike,
  type PwaEnvironment,
  type PwaState,
  type RegistrationLike,
  type ServiceWorkerContainerLike,
  type WorkerLike,
} from '../src/client';
import { MESSAGE_GET_VERSION, MESSAGE_SKIP_WAITING } from '../src/sw-logic';

const CHROME = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15';

class FakeWorker implements WorkerLike {
  state: string;
  readonly messages: unknown[] = [];
  private listeners: (() => void)[] = [];
  constructor(state: string) {
    this.state = state;
  }
  postMessage(message: unknown, transfer?: unknown[]): void {
    this.messages.push(message);
    const port = transfer?.[0] as { reply?: (data: unknown) => void } | undefined;
    if ((message as { type?: string }).type === MESSAGE_GET_VERSION) port?.reply?.({ version: 'aaaaaaaaaaaaaaaa' });
  }
  addEventListener(_type: 'statechange', listener: () => void): void {
    this.listeners.push(listener);
  }
  setState(state: string): void {
    this.state = state;
    for (const l of this.listeners) l();
  }
}

class FakeRegistration implements RegistrationLike {
  installing: FakeWorker | null = null;
  waiting: FakeWorker | null = null;
  active: FakeWorker | null = null;
  updates = 0;
  private updateFound: (() => void)[] = [];
  async update(): Promise<unknown> {
    this.updates++;
    return undefined;
  }
  addEventListener(_type: 'updatefound', listener: () => void): void {
    this.updateFound.push(listener);
  }
  /** Simulates the browser finding and installing a new worker. */
  newVersion(): FakeWorker {
    const worker = new FakeWorker('installing');
    this.installing = worker;
    for (const l of this.updateFound) l();
    return worker;
  }
}

function setup(options: { ua?: string; touch?: number; standalone?: boolean; noSw?: boolean; registerFails?: boolean } = {}) {
  const windowListeners = new Map<string, ((event: unknown) => void)[]>();
  const controllerChange: (() => void)[] = [];
  const registration = new FakeRegistration();
  const registered: { url: string; options: unknown }[] = [];
  let reloads = 0;
  let standalone = options.standalone ?? false;
  const container: ServiceWorkerContainerLike & { controller: FakeWorker | null } = {
    controller: null,
    async register(url, opts) {
      registered.push({ url, options: opts });
      if (options.registerFails) throw new Error('SecurityError');
      return registration;
    },
    addEventListener: (_type, listener) => void controllerChange.push(listener),
  };
  const env: PwaEnvironment = {
    ...(options.noSw ? {} : { serviceWorker: container }),
    onWindowEvent: (type, listener) => windowListeners.set(type, [...(windowListeners.get(type) ?? []), listener]),
    isStandalone: () => standalone,
    userAgent: options.ua ?? CHROME,
    maxTouchPoints: options.touch ?? 5,
    reload: () => void reloads++,
    createChannel: () => {
      const port1: MessagePortLike & { closed: boolean } = { onmessage: null, closed: false, close: () => void (port1.closed = true) };
      return { port1, port2: { reply: (data: unknown) => port1.onmessage?.({ data }) } };
    },
  };
  const { api, start } = createPwaController(env);
  const fire = (type: string, event: unknown = {}) => windowListeners.get(type)?.forEach((l) => l(event));
  return {
    api,
    start,
    registration,
    container,
    registered,
    fire,
    reloads: () => reloads,
    controllerChanged: () => controllerChange.forEach((l) => l()),
    setStandalone: (v: boolean) => (standalone = v),
  };
}

function promptEvent(outcome: 'accepted' | 'dismissed' = 'accepted') {
  const e = { prevented: false, prompts: 0, preventDefault: () => void (e.prevented = true), prompt: async () => void e.prompts++, userChoice: Promise.resolve({ outcome }) };
  return e;
}

test('first visit: registers ./sw.js with scope ./ and no HTTP caching of the worker; offline-ready once active', async () => {
  const t = setup();
  assert.equal(t.api.getState().serviceWorker, 'registering');
  await t.start();
  assert.deepEqual(t.registered, [{ url: './sw.js', options: { scope: './', updateViaCache: 'none' } }]);
  assert.equal(t.api.getState().offlineReady, false);
  const first = t.registration.newVersion();
  first.setState('installed');
  // No controller yet: a first install is not an "update".
  assert.equal(t.api.getState().updateAvailable, false);
  t.registration.installing = null;
  t.registration.active = first;
  first.setState('activated');
  t.container.controller = first;
  t.controllerChanged(); // clients.claim()
  assert.equal(t.reloads(), 0, 'taking control on first install never reloads');
  assert.deepEqual({ sw: t.api.getState().serviceWorker, offline: t.api.getState().offlineReady }, { sw: 'ready', offline: true });
});

test('update flow: waiting version is reported, activates only on applyUpdate, then reloads exactly once', async () => {
  const t = setup();
  const current = new FakeWorker('activated');
  t.registration.active = current;
  t.container.controller = current;
  await t.start();
  const states: boolean[] = [];
  t.api.subscribe((s) => states.push(s.updateAvailable));
  assert.equal(await t.api.applyUpdate(), false, 'nothing waiting yet');
  const next = t.registration.newVersion();
  next.setState('installed');
  t.registration.installing = null;
  t.registration.waiting = next;
  next.setState('installed');
  assert.equal(t.api.getState().updateAvailable, true);
  assert.equal(t.reloads(), 0, 'never reloads without consent');
  assert.equal(await t.api.applyUpdate(), true);
  assert.deepEqual(next.messages, [{ type: MESSAGE_SKIP_WAITING }]);
  t.controllerChanged();
  t.controllerChanged();
  assert.equal(t.reloads(), 1);
  assert.deepEqual(states, [false, true]);
});

test('checkForUpdate asks the registration and survives being offline', async () => {
  const t = setup();
  await t.start();
  await t.api.checkForUpdate();
  assert.equal(t.registration.updates, 1);
  t.registration.update = async () => {
    throw new TypeError('Failed to fetch');
  };
  await t.api.checkForUpdate();
});

test('install prompt: captured, banner suppressed only when the UI subscribed, usable once', async () => {
  const quiet = setup();
  const e1 = promptEvent();
  quiet.fire('beforeinstallprompt', e1);
  assert.equal(e1.prevented, false, 'without a UI subscriber the browser keeps its own install banner');
  assert.equal(quiet.api.getState().installAvailable, true);

  const t = setup();
  const seen: PwaState[] = [];
  const unsubscribe = t.api.subscribe((s) => seen.push(s));
  const e2 = promptEvent('dismissed');
  t.fire('beforeinstallprompt', e2);
  assert.equal(e2.prevented, true);
  assert.equal(await t.api.promptInstall(), 'dismissed');
  assert.equal(e2.prompts, 1);
  assert.equal(await t.api.promptInstall(), 'unavailable');
  assert.deepEqual(seen.map((s) => s.installAvailable), [false, true, false]);
  unsubscribe();
  t.fire('beforeinstallprompt', { not: 'an install event' });
  assert.equal(t.api.getState().installAvailable, false, 'malformed events ignored');
  t.fire('beforeinstallprompt', promptEvent());
  t.fire('appinstalled');
  assert.equal(t.api.getState().installAvailable, false);
});

test('iPhone and iPad get the manual "Share, then Add to Home Screen" hint unless already installed', () => {
  assert.equal(isAppleMobile(IPHONE, 5), true);
  assert.equal(isAppleMobile(IPAD_DESKTOP_UA, 5), true);
  assert.equal(isAppleMobile(IPAD_DESKTOP_UA, 0), false, 'a real Mac');
  assert.equal(isAppleMobile(CHROME, 5), false);
  assert.equal(setup({ ua: IPHONE }).api.getState().manualInstallHint, 'ios-share-menu');
  assert.equal(setup({ ua: IPHONE, standalone: true }).api.getState().manualInstallHint, null);
  assert.equal(setup({ ua: CHROME }).api.getState().manualInstallHint, null);
  assert.equal(setup({ standalone: true }).api.getState().standalone, true);
});

test('unsupported or failing service workers degrade quietly', async () => {
  const none = setup({ noSw: true });
  await none.start();
  assert.equal(none.api.getState().serviceWorker, 'unsupported');
  assert.equal(await none.api.applyUpdate(), false);
  assert.equal(await none.api.shellVersion(), null);
  const failing = setup({ registerFails: true });
  await failing.start();
  assert.equal(failing.api.getState().serviceWorker, 'failed');
});

test('shellVersion asks the controlling worker over a private channel', async () => {
  const t = setup();
  const current = new FakeWorker('activated');
  t.registration.active = current;
  t.container.controller = current;
  await t.start();
  assert.equal(await t.api.shellVersion(), 'aaaaaaaaaaaaaaaa');
});

test('a throwing UI listener does not break the others', () => {
  const t = setup();
  const seen: boolean[] = [];
  t.api.subscribe(() => {
    throw new Error('ui bug');
  });
  t.api.subscribe((s) => seen.push(s.installAvailable));
  t.fire('beforeinstallprompt', promptEvent());
  assert.deepEqual(seen, [false, true]);
});

test('the global is installed once, frozen and read-only; getSynclifePwa checks its version', () => {
  const t = setup();
  const target: Record<string, unknown> = {};
  installPwaGlobal(target, t.api);
  installPwaGlobal(target, setup().api);
  assert.equal(target[PWA_GLOBAL], t.api);
  assert.ok(Object.isFrozen(t.api));
  assert.throws(() => {
    'use strict';
    target[PWA_GLOBAL] = {};
  });
  assert.equal(getSynclifePwa(target), t.api);
  assert.equal(getSynclifePwa({}), undefined);
  assert.equal(getSynclifePwa({ [PWA_GLOBAL]: { apiVersion: 2, subscribe() {} } }), undefined);
});
