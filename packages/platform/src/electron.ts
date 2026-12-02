// PlatformServices for the Electron renderer. Everything privileged happens in
// the main process; the renderer only sees the narrow bridge that the preload
// script exposes with contextBridge (window.synclifeDesktop).
import type { LocalNotification, PlatformServices } from '@synclife/contracts';
import { isPlatformErrorCode, PlatformError, type PlatformErrorCode } from './errors';
import { DEFAULT_MAX_FILE_BYTES, normalizeAccept, resolveAcceptedMimeType, sanitizeFileName } from './file-types';
import { createMemorySecureStorage } from './memory-storage';
import type { ProtectedSecureStorage } from './web-secure-storage';
import { pickedFileFromBytes } from './picked-file';
import { redactNotification } from './privacy';
import { assertNotificationId, assertSecureKey, assertSecureValue, validateNotification } from './validation';

/** Global name under which the preload exposes the bridge. */
export const ELECTRON_BRIDGE_GLOBAL = 'synclifeDesktop';
export const ELECTRON_BRIDGE_VERSION = 1;

export type BridgeResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: PlatformErrorCode; message: string } };

/** A file read by the main process after the user chose it in the native dialog. */
export interface BridgeFile {
  name: string;
  mimeType: string;
  size: number;
  data: Uint8Array;
}

/**
 * The only API the renderer can reach. Every method is validated in the preload
 * and again in the main process; results are plain structured-clone data.
 */
export interface ElectronBridge {
  readonly version: number;
  /**
   * v0.3 (ADR-020): 'os' when the main process can encrypt with Electron safeStorage
   * (macOS Keychain); otherwise 'memory' and the renderer keeps secrets in memory only.
   */
  readonly secureProtection?: 'os' | 'memory';
  pickFile(accept: string[]): Promise<BridgeResult<BridgeFile | null>>;
  secureGet(key: string): Promise<BridgeResult<string | null>>;
  secureSet(key: string, value: string): Promise<BridgeResult<null>>;
  secureDelete(key: string): Promise<BridgeResult<null>>;
  secureClear(): Promise<BridgeResult<null>>;
  notificationPermission(): Promise<BridgeResult<'granted' | 'denied' | 'prompt'>>;
  requestNotificationPermission(): Promise<BridgeResult<'granted' | 'denied'>>;
  scheduleNotification(notification: LocalNotification): Promise<BridgeResult<null>>;
  cancelNotification(id: string): Promise<BridgeResult<null>>;
}

export const okResult = <T>(value: T): BridgeResult<T> => ({ ok: true, value });
export const errorResult = (code: PlatformErrorCode, message: string): BridgeResult<never> => ({
  ok: false,
  error: { code, message },
});

export function isBridgeResult(value: unknown): value is BridgeResult<unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  if (r.ok === true) return 'value' in r;
  if (r.ok === false && typeof r.error === 'object' && r.error !== null) {
    const e = r.error as Record<string, unknown>;
    return isPlatformErrorCode(e.code) && typeof e.message === 'string';
  }
  return false;
}

/** Converts a thrown error into a bridge result without leaking arbitrary messages. */
export function errorToBridgeResult(error: unknown): BridgeResult<never> {
  if (error instanceof PlatformError) return errorResult(error.code, error.message);
  return errorResult('internal', 'Desktop operation failed');
}

/** Finds the preload bridge on the global object, if this is the Electron renderer. */
export function getElectronBridge(globalObject: object = globalThis): ElectronBridge | undefined {
  const candidate = (globalObject as Record<string, unknown>)[ELECTRON_BRIDGE_GLOBAL];
  if (typeof candidate !== 'object' || candidate === null) return undefined;
  const bridge = candidate as Partial<ElectronBridge>;
  return bridge.version === ELECTRON_BRIDGE_VERSION && typeof bridge.pickFile === 'function'
    ? (candidate as ElectronBridge)
    : undefined;
}

async function unwrap<T>(call: Promise<BridgeResult<T>>, check?: (value: unknown) => value is T): Promise<T> {
  let result: unknown;
  try {
    result = await call;
  } catch {
    throw new PlatformError('internal', 'Desktop bridge call failed');
  }
  if (!isBridgeResult(result)) throw new PlatformError('internal', 'Unexpected desktop bridge response');
  if (!result.ok) throw new PlatformError(result.error.code, result.error.message);
  if (check && !check(result.value)) throw new PlatformError('internal', 'Unexpected desktop bridge response');
  return result.value as T;
}

const isNull = (v: unknown): v is null => v === null;
/** Realm-independent check: contextBridge copies typed arrays into the page's realm. */
const isUint8Array = (v: unknown): v is Uint8Array => Object.prototype.toString.call(v) === '[object Uint8Array]';
const isStringOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';

export interface ElectronPlatformOptions {
  maxFileBytes?: number;
}

export function createElectronPlatform(bridge: ElectronBridge, options: ElectronPlatformOptions = {}): PlatformServices & { secureStorage: ProtectedSecureStorage } {
  if (!bridge || bridge.version !== ELECTRON_BRIDGE_VERSION) {
    throw new PlatformError('unavailable', 'Desktop bridge is missing or incompatible');
  }
  const maxBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;

  const bridgeStorage: ProtectedSecureStorage = {
    protection: 'os',
    async get(key) {
      assertSecureKey(key);
      return unwrap(bridge.secureGet(key), isStringOrNull);
    },
    async set(key, value) {
      assertSecureKey(key);
      assertSecureValue(value);
      await unwrap(bridge.secureSet(key, value), isNull);
    },
    async delete(key) {
      assertSecureKey(key);
      await unwrap(bridge.secureDelete(key), isNull);
    },
    async clear() {
      await unwrap(bridge.secureClear(), isNull);
    },
  };
  // Without OS encryption the main process refuses to store anything (fail closed):
  // keep secrets in this window's memory instead, and say so.
  const secureStorage: ProtectedSecureStorage = bridge.secureProtection === 'os' ? bridgeStorage : createMemorySecureStorage();

  return {
    kind: 'electron',
    async pickFile({ accept }) {
      const mimeTypes = normalizeAccept(accept);
      const file = await unwrap(bridge.pickFile(mimeTypes));
      if (file === null) return null;
      if (
        typeof file !== 'object' ||
        !isUint8Array(file.data) ||
        typeof file.name !== 'string' ||
        typeof file.mimeType !== 'string' ||
        file.size !== file.data.byteLength
      ) {
        throw new PlatformError('internal', 'Unexpected desktop bridge response');
      }
      if (file.size > maxBytes) throw new PlatformError('file_too_large', 'File is too large');
      const name = sanitizeFileName(file.name);
      const mimeType = resolveAcceptedMimeType(name, file.mimeType, mimeTypes);
      return pickedFileFromBytes(name, mimeType, file.data);
    },
    // No camera on the desktop shell: rota photos come from the phone or a file.
    secureStorage,
    notifications: {
      // Main-process timers: reminders fire only while the app is running (it stays in the Dock).
      deliversWhenClosed: false,
      async permission() {
        return unwrap(bridge.notificationPermission(), (v): v is 'granted' | 'denied' | 'prompt' =>
          v === 'granted' || v === 'denied' || v === 'prompt',
        );
      },
      async requestPermission() {
        return unwrap(bridge.requestNotificationPermission(), (v): v is 'granted' | 'denied' =>
          v === 'granted' || v === 'denied',
        );
      },
      async schedule(input) {
        // Redact before crossing IPC so hidden details never leave the renderer.
        const notification = redactNotification(validateNotification(input));
        await unwrap(bridge.scheduleNotification(notification), isNull);
      },
      async cancel(id) {
        assertNotificationId(id);
        await unwrap(bridge.cancelNotification(id), isNull);
      },
    },
  };
}
