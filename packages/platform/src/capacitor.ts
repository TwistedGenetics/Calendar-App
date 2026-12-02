// PlatformServices for the Capacitor iOS/Android shell. Plugins are injected as
// minimal structural interfaces so this logic is testable without Capacitor.
// The shapes follow (unverified until installed, see docs/platform/REPORT.md):
//   camera             @capacitor/camera >= 8.1 (takePhoto)
//   filePicker         @capawesome/capacitor-file-picker >= 8.1 (webPath)
//   secureStorage      @aparajita/capacitor-secure-storage 8 (iOS Keychain / Android Keystore)
//   localNotifications @capacitor/local-notifications 8
// Capacitor Preferences is NOT secure storage (plain UserDefaults/SharedPreferences)
// and must never hold tokens. The web builds of these plugins use localStorage,
// so this adapter refuses to run on the web: use createWebPlatform there.
import type { NotificationService, PickedFile, PlatformServices } from '@synclife/contracts';
import { PlatformError } from './errors';
import {
  contentMatchesMimeType,
  DEFAULT_MAX_FILE_BYTES,
  normalizeAccept,
  resolveAcceptedMimeType,
  sanitizeFileName,
} from './file-types';
import { pickedFileFromBytes, pickedFileFromLoader } from './picked-file';
import { presentNotification } from './privacy';
import { PAST_TOLERANCE_MS } from './scheduler';
import { assertNotificationId, assertSecureKey, assertSecureValue, validateNotification } from './validation';
import type { ProtectedSecureStorage } from './web-secure-storage';

export interface CapacitorCameraPlugin {
  takePhoto(options: {
    quality?: number;
    correctOrientation?: boolean;
    saveToGallery?: boolean;
    includeMetadata?: boolean;
  }): Promise<{ webPath?: string; uri?: string; metadata?: { format?: string; size?: number } }>;
  checkPermissions(): Promise<{ camera: string }>;
  requestPermissions(options?: { permissions: ('camera' | 'photos')[] }): Promise<{ camera: string }>;
}

export interface CapacitorFilePickerPlugin {
  pickFiles(options?: { types?: string[]; limit?: number; readData?: boolean }): Promise<{
    files: { name: string; mimeType: string; size: number; webPath?: string }[];
  }>;
}

export interface CapacitorSecureStoragePlugin {
  get(key: string, convertDate?: boolean): Promise<unknown>;
  set(key: string, data: string, convertDate?: boolean): Promise<void>;
  remove(key: string): Promise<unknown>;
  clear(): Promise<void>;
  /** Scopes keys so clear() only removes SYNC LIFE entries. */
  setKeyPrefix?(prefix: string): Promise<void>;
  /** iOS: false keeps items out of iCloud Keychain. */
  setSynchronize?(sync: boolean): Promise<void>;
  /** iOS keychain accessibility; see KEYCHAIN_AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY. */
  setDefaultKeychainAccess?(access: number): Promise<void>;
}

export interface CapacitorNotificationSchema {
  id: number;
  title: string;
  body: string;
  schedule?: { at?: Date; allowWhileIdle?: boolean };
}

export interface CapacitorLocalNotificationsPlugin {
  schedule(options: { notifications: CapacitorNotificationSchema[] }): Promise<unknown>;
  cancel(options: { notifications: { id: number }[] }): Promise<void>;
  checkPermissions(): Promise<{ display: string }>;
  requestPermissions(): Promise<{ display: string }>;
}

export interface CapacitorPlugins {
  /** Result of Capacitor.getPlatform(). */
  platform: string;
  camera?: CapacitorCameraPlugin;
  filePicker: CapacitorFilePickerPlugin;
  secureStorage: CapacitorSecureStoragePlugin;
  localNotifications: CapacitorLocalNotificationsPlugin;
  /** Reads a Capacitor webPath (same-origin URL) into bytes. Defaults to fetch(). */
  readWebPath?: (webPath: string) => Promise<Uint8Array>;
  now?: () => number;
}

export interface CapacitorPlatformOptions {
  maxFileBytes?: number;
}

/** @aparajita/capacitor-secure-storage KeychainAccess.afterFirstUnlockThisDeviceOnly. */
export const KEYCHAIN_AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY = 3;
export const SECURE_KEY_PREFIX = 'synclife_';

/** Deterministic 31-bit positive id for a contract notification id (Android needs a 32-bit int). */
export function notificationNumericId(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const positive = hash & 0x7fffffff;
  return positive === 0 ? 1 : positive;
}

/** Plugins report a user cancelling a picker or the camera as a rejected promise. */
export function isCancellation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const e = error as { message?: unknown; code?: unknown };
  const text = `${typeof e.message === 'string' ? e.message : ''} ${typeof e.code === 'string' ? e.code : ''}`;
  return /cancel/i.test(text);
}

async function defaultReadWebPath(webPath: string): Promise<Uint8Array> {
  const response = await globalThis.fetch(webPath);
  if (!response.ok) throw new PlatformError('internal', 'Could not read the selected file');
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * v0.3 protection of the native store. iOS: Keychain items are encrypted with keys the
 * Secure Enclave protects (every device that runs iOS 15+ has one), so 'hardware'.
 * Android: an AES-GCM key per item in the Android Keystore; hardware backing (TEE or
 * StrongBox) varies by device and is not checked, so 'os'.
 */
export function nativeStorageProtection(platform: string): 'hardware' | 'os' {
  return platform === 'ios' ? 'hardware' : 'os';
}

function createKeychainStorage(plugin: CapacitorSecureStoragePlugin, protection: 'hardware' | 'os'): ProtectedSecureStorage {
  let ready: Promise<void> | undefined;
  const ensureReady = (): Promise<void> => {
    ready ??= (async () => {
      await plugin.setKeyPrefix?.(SECURE_KEY_PREFIX);
      await plugin.setSynchronize?.(false);
      await plugin.setDefaultKeychainAccess?.(KEYCHAIN_AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY);
    })().catch(() => {
      ready = undefined;
      // Fail closed: never store tokens with an unknown (possibly iCloud-synced) policy.
      throw new PlatformError('storage_unavailable', 'Secure storage could not be configured');
    });
    return ready;
  };
  const guarded = async <T>(op: () => Promise<T>): Promise<T> => {
    await ensureReady();
    try {
      return await op();
    } catch {
      throw new PlatformError('storage_unavailable', 'Secure storage operation failed');
    }
  };
  return {
    protection,
    async get(key) {
      assertSecureKey(key);
      const value = await guarded(() => plugin.get(key, false));
      if (value === null || value === undefined) return null;
      if (typeof value !== 'string') throw new PlatformError('storage_unavailable', 'Unexpected secure storage value');
      return value;
    },
    async set(key, value) {
      assertSecureKey(key);
      assertSecureValue(value);
      await guarded(() => plugin.set(key, value, false));
    },
    async delete(key) {
      assertSecureKey(key);
      await guarded(() => plugin.remove(key));
    },
    async clear() {
      await guarded(() => plugin.clear());
    },
  };
}

function mapDisplayPermission(state: string): 'granted' | 'denied' | 'prompt' {
  if (state === 'granted') return 'granted';
  if (state === 'denied') return 'denied';
  return 'prompt';
}

function createNativeNotifications(plugin: CapacitorLocalNotificationsPlugin, now: () => number): NotificationService {
  const permission = async () => mapDisplayPermission((await plugin.checkPermissions()).display);
  return {
    // Scheduled with the OS (UNUserNotificationCenter / AlarmManager): delivered while the app is closed.
    deliversWhenClosed: true,
    permission,
    async requestPermission() {
      const current = await permission();
      if (current !== 'prompt') return current;
      return (await plugin.requestPermissions()).display === 'granted' ? 'granted' : 'denied';
    },
    async schedule(input) {
      const notification = validateNotification(input);
      const atMs = Date.parse(notification.at);
      if (atMs < now() - PAST_TOLERANCE_MS) throw new PlatformError('invalid_argument', 'Notification time is in the past');
      if ((await permission()) !== 'granted') {
        throw new PlatformError('permission_denied', 'Notification permission has not been granted');
      }
      const content = presentNotification(notification);
      await plugin.schedule({
        notifications: [
          {
            id: notificationNumericId(notification.id),
            title: content.title,
            body: content.body,
            // A slightly late reminder fires promptly instead of being dropped by iOS.
            schedule: { at: new Date(Math.max(atMs, now() + 1000)), allowWhileIdle: true },
          },
        ],
      });
    },
    async cancel(id) {
      assertNotificationId(id);
      await plugin.cancel({ notifications: [{ id: notificationNumericId(id) }] });
    },
  };
}

function imageMimeFromFormat(format: string | undefined): string {
  const f = (format ?? 'jpeg').toLowerCase();
  if (f === 'png') return 'image/png';
  if (f === 'heic') return 'image/heic';
  if (f === 'jpeg' || f === 'jpg') return 'image/jpeg';
  throw new PlatformError('unsupported_type', 'Unsupported photo format');
}

export function createCapacitorPlatform(plugins: CapacitorPlugins, options: CapacitorPlatformOptions = {}): PlatformServices {
  if (plugins.platform !== 'ios' && plugins.platform !== 'android') {
    throw new PlatformError('unavailable', 'Capacitor adapter only runs on iOS or Android; use createWebPlatform on the web');
  }
  const kind = plugins.platform;
  const maxBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const readWebPath = plugins.readWebPath ?? defaultReadWebPath;
  const now = plugins.now ?? (() => Date.now());

  const lazyFile = (name: string, mimeType: string, size: number, webPath: string): PickedFile =>
    pickedFileFromLoader(name, mimeType, size, maxBytes, () => readWebPath(webPath), (bytes) => {
      if (!contentMatchesMimeType(bytes, mimeType)) {
        throw new PlatformError('unsupported_type', 'File content does not match its type');
      }
    });

  const services: PlatformServices = {
    kind,
    async pickFile({ accept }) {
      const mimeTypes = normalizeAccept(accept);
      let result: Awaited<ReturnType<CapacitorFilePickerPlugin['pickFiles']>>;
      try {
        result = await plugins.filePicker.pickFiles({ types: mimeTypes, limit: 1, readData: false });
      } catch (error) {
        if (isCancellation(error)) return null;
        throw new PlatformError('internal', 'Could not open the file picker');
      }
      const file = result.files[0];
      if (!file) return null;
      const name = sanitizeFileName(file.name);
      const mimeType = resolveAcceptedMimeType(name, file.mimeType, mimeTypes);
      if (file.size > maxBytes) throw new PlatformError('file_too_large', 'File is too large');
      if (!file.webPath) throw new PlatformError('internal', 'The selected file cannot be read');
      return lazyFile(name, mimeType, file.size, file.webPath);
    },
    secureStorage: createKeychainStorage(plugins.secureStorage, nativeStorageProtection(plugins.platform)),
    notifications: createNativeNotifications(plugins.localNotifications, now),
  };

  const camera = plugins.camera;
  if (camera) {
    services.capturePhoto = async () => {
      let state = (await camera.checkPermissions()).camera;
      if (state === 'prompt' || state === 'prompt-with-rationale') {
        state = (await camera.requestPermissions({ permissions: ['camera'] })).camera;
      }
      if (state !== 'granted' && state !== 'limited') {
        throw new PlatformError('permission_denied', 'Camera permission has not been granted');
      }
      let photo: Awaited<ReturnType<CapacitorCameraPlugin['takePhoto']>>;
      try {
        photo = await camera.takePhoto({ quality: 90, correctOrientation: true, saveToGallery: false, includeMetadata: true });
      } catch (error) {
        if (isCancellation(error)) return null;
        throw new PlatformError('internal', 'Could not take a photo');
      }
      if (!photo.webPath) throw new PlatformError('internal', 'The photo cannot be read');
      const mimeType = imageMimeFromFormat(photo.metadata?.format);
      const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/heic' ? 'heic' : 'jpg';
      if ((photo.metadata?.size ?? 0) > maxBytes) throw new PlatformError('file_too_large', 'Photo is too large');
      // Photos are read eagerly so the reported size is exact.
      const bytes = await readWebPath(photo.webPath);
      if (bytes.byteLength > maxBytes) throw new PlatformError('file_too_large', 'Photo is too large');
      if (!contentMatchesMimeType(bytes, mimeType)) {
        throw new PlatformError('unsupported_type', 'Photo content does not match its type');
      }
      return pickedFileFromBytes(`camera-capture.${ext}`, mimeType, bytes);
    };
  }
  return services;
}
