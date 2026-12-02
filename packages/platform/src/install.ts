// PlatformServices.install (contract v0.3 item 13, platform-004) for the installable web app.
//
// The PWA build loads pwa.js before app.js; it installs a frozen hook on
// window.synclifePwa (apps/web/src/client.ts). The UI bundle never imports apps/web, so
// this adapter finds the hook at run time and maps it to the contract's AppInstallService.
// Absent everywhere else (plain web, Electron, Capacitor): `install` is then undefined.
import type { AppInstallService, AppInstallState } from '@synclife/contracts';

export const PWA_HOOK_GLOBAL = 'synclifePwa';
export const PWA_HOOK_VERSION = 1;

interface PwaHookLike {
  apiVersion: number;
  getState(): unknown;
  subscribe(listener: (state: unknown) => void): () => void;
  promptInstall(): Promise<unknown>;
  applyUpdate(): Promise<unknown>;
}

function findHook(globalObject: object): PwaHookLike | null {
  const h = (globalObject as Record<string, unknown>)[PWA_HOOK_GLOBAL] as Partial<PwaHookLike> | undefined;
  if (!h || typeof h !== 'object' || h.apiVersion !== PWA_HOOK_VERSION) return null;
  return typeof h.getState === 'function' && typeof h.subscribe === 'function' && typeof h.promptInstall === 'function' && typeof h.applyUpdate === 'function' ? (h as PwaHookLike) : null;
}

/** Contract state from whatever the hook reports; anything unexpected reads as "nothing to offer". */
export function toAppInstallState(raw: unknown): AppInstallState {
  const s = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    standalone: s.standalone === true,
    installAvailable: s.installAvailable === true,
    manualInstallHint: s.manualInstallHint === 'ios-share-menu' ? 'ios-share-menu' : null,
    offlineReady: s.offlineReady === true,
    updateAvailable: s.updateAvailable === true,
  };
}

/**
 * The install/update service of the PWA, or null outside it. subscribe() calls the
 * listener at once and on every change; subscribing also tells the hook that the UI shows
 * its own install affordance, so Chromium's automatic banner is suppressed. Nothing here
 * reloads the page on its own: only applyUpdate() does, once, when the user asks.
 */
export function createPwaInstallService(globalObject: object = globalThis): AppInstallService | null {
  const hook = findHook(globalObject);
  if (!hook) return null;
  return Object.freeze({
    getState: () => toAppInstallState(hook.getState()),
    subscribe(listener: (state: AppInstallState) => void) {
      if (typeof listener !== 'function') throw new TypeError('listener must be a function');
      return hook.subscribe((state) => listener(toAppInstallState(state)));
    },
    async promptInstall() {
      try {
        const outcome = await hook.promptInstall();
        return outcome === 'accepted' || outcome === 'dismissed' ? outcome : 'unavailable';
      } catch {
        return 'unavailable';
      }
    },
    async applyUpdate() {
      try {
        return (await hook.applyUpdate()) === true;
      } catch {
        return false;
      }
    },
  } satisfies AppInstallService);
}
