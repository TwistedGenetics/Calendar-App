// PlatformServices for browsers (and the fallback inside any web view).
// - Files: a hidden <input type="file"> with validated accept filters.
// - Camera: the same input with capture="environment" where the browser supports it.
// - Secure storage (ADR-020): where IndexedDB, WebCrypto and a secure context exist,
//   keys starting with "persist:" are kept in IndexedDB encrypted under a non-extractable
//   AES-GCM key (protection 'non-extractable-key'), and a non-extractable ES256 device key
//   signs proofs (deviceKey); every other key is memory only. Elsewhere: memory only
//   (protection 'memory'). Never localStorage, sessionStorage, cookies or the Cache API.
// - Notifications: the Notification API, with an in-page timer for the "at" time.
import type { AppInstallService, NotificationService, PickedFile, PlatformServices } from '@synclife/contracts';
import { PlatformError } from './errors';
import {
  contentMatchesMimeType,
  DEFAULT_MAX_FILE_BYTES,
  normalizeAccept,
  resolveAcceptedMimeType,
  sanitizeFileName,
} from './file-types';
import { createPwaInstallService } from './install';
import { createMemorySecureStorage } from './memory-storage';
import { browserSecureStorageDeps, createWebSecurity, type DeviceKey, type ProtectedSecureStorage } from './web-secure-storage';
import { pickedFileFromLoader } from './picked-file';
import { presentNotification } from './privacy';
import { createTimerQueue, defaultTimerApi, type TimerApi } from './scheduler';
import { assertNotificationId, validateNotification } from './validation';

export interface FileLike {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** The subset of HTMLInputElement the picker uses. */
export interface FileInputLike {
  accept: string;
  readonly files: ArrayLike<FileLike> | null;
  setAttribute(name: string, value: string): void;
  addEventListener(type: 'change' | 'cancel', listener: () => void, options?: { once?: boolean }): void;
  click(): void;
  remove(): void;
}

/** The subset of the Notification API used. */
export interface WebNotificationApi {
  readonly permission: string;
  requestPermission(): Promise<string>;
  show(title: string, options: { body: string; tag: string }): void;
}

export interface WebEnvironment {
  /** Creates a hidden file input attached to the document; undefined without a DOM. */
  createFileInput?: () => FileInputLike;
  /** True when the browser implements the input "capture" attribute (mobile browsers). */
  supportsCapture: boolean;
  notifications?: WebNotificationApi;
  timers: TimerApi;
  /** Persistent secure storage and device key (browser with IndexedDB + WebCrypto + secure context). */
  security?: { secureStorage: ProtectedSecureStorage; deviceKey: DeviceKey } | null;
  /** v0.3 PlatformServices.install: the PWA's install/update service (pwa.js hook), else null. */
  install?: AppInstallService | null;
}

export interface WebPlatformOptions {
  env?: WebEnvironment;
  maxFileBytes?: number;
}

/** Real browser environment. Safe to call where there is no DOM (returns a degraded environment). */
export function browserEnvironment(): WebEnvironment {
  const doc = typeof document === 'undefined' ? undefined : document;
  const NotificationCtor = typeof Notification === 'undefined' ? undefined : Notification;
  const deps = browserSecureStorageDeps();
  const env: WebEnvironment = {
    supportsCapture: doc ? 'capture' in doc.createElement('input') : false,
    timers: defaultTimerApi(),
    security: deps ? createWebSecurity(deps) : null,
    install: createPwaInstallService(),
  };
  if (doc) {
    env.createFileInput = () => {
      const input = doc.createElement('input');
      input.type = 'file';
      input.tabIndex = -1;
      input.setAttribute('aria-hidden', 'true');
      input.style.display = 'none'; // CSSOM, permitted by a strict style-src CSP
      doc.body.appendChild(input);
      return input;
    };
  }
  if (NotificationCtor) {
    env.notifications = {
      get permission() {
        return NotificationCtor.permission;
      },
      requestPermission: () => NotificationCtor.requestPermission(),
      show: (title, options) => {
        new NotificationCtor(title, options);
      },
    };
  }
  return env;
}

function createWebNotifications(env: WebEnvironment): NotificationService {
  const queue = createTimerQueue(env.timers);
  const api = env.notifications;
  const current = (): 'granted' | 'denied' | 'prompt' => {
    if (!api) return 'denied';
    if (api.permission === 'granted') return 'granted';
    if (api.permission === 'denied') return 'denied';
    return 'prompt';
  };
  return {
    // Web reminders are in-page timers: they fire only while the page is open.
    deliversWhenClosed: false,
    async permission() {
      return current();
    },
    async requestPermission() {
      if (!api) return 'denied';
      if (current() !== 'prompt') return current() === 'granted' ? 'granted' : 'denied';
      const result = await api.requestPermission();
      return result === 'granted' ? 'granted' : 'denied';
    },
    async schedule(input) {
      const notification = validateNotification(input);
      if (!api) throw new PlatformError('unavailable', 'Notifications are not available in this browser');
      if (current() !== 'granted') throw new PlatformError('permission_denied', 'Notification permission has not been granted');
      const content = presentNotification(notification);
      queue.schedule(notification.id, Date.parse(notification.at), () => {
        if (current() === 'granted') api.show(content.title, { body: content.body, tag: notification.id });
      });
    },
    async cancel(id) {
      assertNotificationId(id);
      queue.cancel(id);
    },
  };
}

/** Web PlatformServices plus the device key where the browser can hold one (ADR-020). */
export type WebPlatformServices = PlatformServices & { secureStorage: ProtectedSecureStorage; readonly deviceKey?: DeviceKey };

export function createWebPlatform(options: WebPlatformOptions = {}): WebPlatformServices {
  const env = options.env ?? browserEnvironment();
  const maxBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  let settleActive: ((file: FileLike | null) => void) | undefined;

  const chooseFile = (acceptMimeTypes: string[], capture: boolean): Promise<FileLike | null> => {
    if (!env.createFileInput) {
      return Promise.reject(new PlatformError('unavailable', 'File picking is not available here'));
    }
    settleActive?.(null); // only one picker at a time; a superseded pick resolves as cancelled
    const input = env.createFileInput();
    input.accept = acceptMimeTypes.join(',');
    if (capture) input.setAttribute('capture', 'environment');
    return new Promise<FileLike | null>((resolve) => {
      let settled = false;
      const settle = (file: FileLike | null) => {
        if (settled) return;
        settled = true;
        if (settleActive === settle) settleActive = undefined;
        input.remove();
        resolve(file);
      };
      settleActive = settle;
      input.addEventListener('change', () => settle(input.files?.[0] ?? null), { once: true });
      input.addEventListener('cancel', () => settle(null), { once: true });
      input.click();
    });
  };

  const toPickedFile = (file: FileLike, acceptMimeTypes: string[]): PickedFile => {
    const name = sanitizeFileName(file.name);
    const mimeType = resolveAcceptedMimeType(name, file.type, acceptMimeTypes);
    if (file.size > maxBytes) throw new PlatformError('file_too_large', 'File is too large');
    return pickedFileFromLoader(
      name,
      mimeType,
      file.size,
      maxBytes,
      async () => new Uint8Array(await file.arrayBuffer()),
      (bytes) => {
        if (!contentMatchesMimeType(bytes, mimeType)) {
          throw new PlatformError('unsupported_type', 'File content does not match its type');
        }
      },
    );
  };

  const services: WebPlatformServices = {
    kind: 'web',
    async pickFile({ accept }) {
      const mimeTypes = normalizeAccept(accept);
      const file = await chooseFile(mimeTypes, false);
      return file ? toPickedFile(file, mimeTypes) : null;
    },
    secureStorage: env.security?.secureStorage ?? createMemorySecureStorage(),
    notifications: createWebNotifications(env),
    ...(env.security ? { deviceKey: env.security.deviceKey } : {}),
    ...(env.install ? { install: env.install } : {}),
  };
  if (env.supportsCapture) {
    services.capturePhoto = async () => {
      const mimeTypes = normalizeAccept(['image/*']);
      const file = await chooseFile(mimeTypes, true);
      return file ? toPickedFile(file, mimeTypes) : null;
    };
  }
  return services;
}
