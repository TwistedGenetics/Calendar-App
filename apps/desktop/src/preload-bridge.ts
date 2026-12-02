// The object the preload exposes as window.synclifeDesktop. It forwards to a
// fixed set of IPC channels only (ipcRenderer itself is never exposed),
// validates arguments before sending, and checks the shape of every reply.
import {
  assertNotificationId,
  assertSecureKey,
  assertSecureValue,
  ELECTRON_BRIDGE_VERSION,
  errorResult,
  errorToBridgeResult,
  isBridgeResult,
  normalizeAccept,
  validateNotification,
  type BridgeResult,
  type ElectronBridge,
} from '@synclife/platform';
import type { IpcRendererLike } from './electron-api';
import { IPC_CHANNELS } from './ipc';

export function createPreloadBridge(ipc: IpcRendererLike, secureProtection: 'os' | 'memory' = 'memory'): ElectronBridge {
  const call = async <T>(validate: () => unknown[], channel: string): Promise<BridgeResult<T>> => {
    let args: unknown[];
    try {
      args = validate();
    } catch (error) {
      return errorToBridgeResult(error);
    }
    try {
      const reply = await ipc.invoke(channel, ...args);
      return isBridgeResult(reply) ? (reply as BridgeResult<T>) : errorResult('internal', 'Unexpected desktop response');
    } catch {
      return errorResult('internal', 'Desktop bridge call failed');
    }
  };

  return Object.freeze({
    version: ELECTRON_BRIDGE_VERSION,
    secureProtection: secureProtection === 'os' ? 'os' : 'memory',
    pickFile: (accept: string[]) => call(() => [normalizeAccept(accept)], IPC_CHANNELS.pickFile),
    secureGet: (key: string) =>
      call(() => {
        assertSecureKey(key);
        return [key];
      }, IPC_CHANNELS.secureGet),
    secureSet: (key: string, value: string) =>
      call(() => {
        assertSecureKey(key);
        assertSecureValue(value);
        return [key, value];
      }, IPC_CHANNELS.secureSet),
    secureDelete: (key: string) =>
      call(() => {
        assertSecureKey(key);
        return [key];
      }, IPC_CHANNELS.secureDelete),
    secureClear: () => call(() => [], IPC_CHANNELS.secureClear),
    notificationPermission: () => call(() => [], IPC_CHANNELS.notificationPermission),
    requestNotificationPermission: () => call(() => [], IPC_CHANNELS.requestNotificationPermission),
    scheduleNotification: (notification) =>
      call(() => [validateNotification(notification)], IPC_CHANNELS.scheduleNotification),
    cancelNotification: (id: string) =>
      call(() => {
        assertNotificationId(id);
        return [id];
      }, IPC_CHANNELS.cancelNotification),
  } satisfies ElectronBridge) as ElectronBridge;
}
