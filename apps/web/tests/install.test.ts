// PlatformServices.install (contract v0.3 item 13) over the real PWA hook: the page-side
// controller (src/client.ts) installed on a global, then found and mapped by
// @synclife/platform exactly as app.js does at run time. Fake service-worker APIs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AppInstallState } from '@synclife/contracts';
import { createPwaInstallService, createWebPlatform, toAppInstallState } from '@synclife/platform';
import { createPwaController, installPwaGlobal, type PwaEnvironment, type RegistrationLike, type WorkerLike } from '../src/client';

const CHROME = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';

function worker(state: string): WorkerLike & { setState(s: string): void; messages: unknown[] } {
  const listeners: (() => void)[] = [];
  const w = {
    state,
    messages: [] as unknown[],
    postMessage: (m: unknown) => void w.messages.push(m),
    addEventListener: (_t: 'statechange', l: () => void) => void listeners.push(l),
    setState(s: string) {
      w.state = s;
      listeners.forEach((l) => l());
    },
  };
  return w;
}

function pwa(ua = CHROME) {
  const win = new Map<string, ((e: unknown) => void)[]>();
  const controllerChange: (() => void)[] = [];
  let reloads = 0;
  const updateFound: (() => void)[] = [];
  const registration: RegistrationLike & { installing: WorkerLike | null; waiting: WorkerLike | null; active: WorkerLike | null } = {
    installing: null,
    waiting: null,
    active: null,
    update: async () => undefined,
    addEventListener: (_t: 'updatefound', l: () => void) => void updateFound.push(l),
  };
  const container = { controller: null as WorkerLike | null, register: async () => registration, addEventListener: (_t: 'controllerchange', l: () => void) => void controllerChange.push(l) };
  const env: PwaEnvironment = {
    serviceWorker: container,
    onWindowEvent: (type, l) => win.set(type, [...(win.get(type) ?? []), l]),
    isStandalone: () => false,
    userAgent: ua,
    maxTouchPoints: 5,
    reload: () => void reloads++,
    createChannel: () => {
      const port1 = { onmessage: null as ((e: { data: unknown }) => void) | null, close: () => undefined };
      return { port1, port2: {} };
    },
  };
  const { api, start } = createPwaController(env);
  const global: Record<string, unknown> = {};
  installPwaGlobal(global, api);
  return { global, api, start, registration, container, updateFound, controllerChange, fire: (t: string, e: unknown) => win.get(t)?.forEach((l) => l(e)), reloads: () => reloads };
}

test('install service: absent without the PWA hook; frozen contract shape with it', () => {
  assert.equal(createPwaInstallService({}), null);
  assert.equal(createPwaInstallService({ synclifePwa: { apiVersion: 2, getState() {}, subscribe() {}, promptInstall() {}, applyUpdate() {} } }), null);
  const service = createPwaInstallService(pwa().global);
  assert.ok(service && Object.isFrozen(service));
  assert.deepEqual(Object.keys(service).sort(), ['applyUpdate', 'getState', 'promptInstall', 'subscribe']);
  assert.deepEqual(Object.keys(service.getState()).sort(), ['installAvailable', 'manualInstallHint', 'offlineReady', 'standalone', 'updateAvailable'], 'exactly AppInstallState (no serviceWorker field)');
});

test('Chromium: install prompt captured, offered, prompted once; state updates reach subscribers', async () => {
  const p = pwa();
  const service = createPwaInstallService(p.global)!;
  const seen: AppInstallState[] = [];
  const unsubscribe = service.subscribe((s) => seen.push(s));
  assert.equal(seen.length, 1, 'called at once');
  let prompts = 0;
  const event = { preventDefault: () => undefined, prompt: async () => void prompts++, userChoice: Promise.resolve({ outcome: 'accepted' }) };
  p.fire('beforeinstallprompt', event);
  assert.equal(service.getState().installAvailable, true);
  assert.equal(seen.at(-1)!.installAvailable, true);
  assert.equal(await service.promptInstall(), 'accepted');
  assert.equal(await service.promptInstall(), 'unavailable', 'the browser allows one prompt per event');
  assert.equal(prompts, 1);
  unsubscribe();
});

test('iPhone: no prompt, the share-menu hint instead', () => {
  const service = createPwaInstallService(pwa(IPHONE).global)!;
  assert.deepEqual(service.getState(), { standalone: false, installAvailable: false, manualInstallHint: 'ios-share-menu', offlineReady: false, updateAvailable: false });
});

test('offline-ready and update: updateAvailable only when a new version waits; applyUpdate reloads once', async () => {
  const p = pwa();
  const current = worker('activated');
  p.registration.active = current;
  p.container.controller = current;
  await p.start();
  const service = createPwaInstallService(p.global)!;
  assert.equal(service.getState().offlineReady, true);
  assert.equal(await service.applyUpdate(), false, 'nothing waiting');
  const next = worker('installing');
  p.registration.installing = next;
  p.updateFound.forEach((l) => l());
  next.setState('installed');
  p.registration.installing = null;
  p.registration.waiting = next;
  next.setState('installed');
  assert.equal(service.getState().updateAvailable, true);
  assert.equal(p.reloads(), 0, 'never reloads without consent');
  assert.equal(await service.applyUpdate(), true);
  p.container.controller = next;
  p.controllerChange.forEach((l) => l());
  assert.equal(p.reloads(), 1);
});

test('unexpected hook values never leak through; hook failures read as unavailable/false', async () => {
  assert.deepEqual(toAppInstallState({ standalone: 'yes', installAvailable: 1, manualInstallHint: 'android', offlineReady: true, updateAvailable: null, extra: 1 }), {
    standalone: false,
    installAvailable: false,
    manualInstallHint: null,
    offlineReady: true,
    updateAvailable: false,
  });
  const broken = createPwaInstallService({
    synclifePwa: {
      apiVersion: 1,
      getState: () => null,
      subscribe: () => () => undefined,
      promptInstall: async () => {
        throw new Error('x');
      },
      applyUpdate: async () => 'yes',
    },
  })!;
  assert.equal(await broken.promptInstall(), 'unavailable');
  assert.equal(await broken.applyUpdate(), false);
  assert.throws(() => broken.subscribe(42 as never), TypeError);
});

test('createWebPlatform exposes install only when the PWA hook is there', () => {
  const timers = { now: () => 0, setTimer: () => 0, clearTimer: () => undefined };
  const withHook = createWebPlatform({ env: { supportsCapture: false, timers, install: createPwaInstallService(pwa().global) } });
  assert.equal(typeof withHook.install?.promptInstall, 'function');
  assert.equal(createWebPlatform({ env: { supportsCapture: false, timers } }).install, undefined);
});
