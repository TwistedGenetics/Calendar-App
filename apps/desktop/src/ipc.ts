// IPC surface between preload and main. Every handler checks the sender, the
// exact argument count and every argument, and returns a BridgeResult envelope
// (thrown errors are converted without forwarding their messages).
import type { LocalNotification } from '@synclife/contracts';
import {
  assertNotificationId,
  assertSecureKey,
  assertSecureValue,
  errorResult,
  errorToBridgeResult,
  normalizeAccept,
  okResult,
  PlatformError,
  validateNotification,
  type BridgeFile,
  type BridgeResult,
} from '@synclife/platform';
import type { IpcMainInvokeEventLike, IpcMainLike } from './electron-api';
import type { IpcSenderInfo } from './security/policies';

export const IPC_CHANNELS = Object.freeze({
  pickFile: 'synclife:file:pick',
  secureGet: 'synclife:secure:get',
  secureSet: 'synclife:secure:set',
  secureDelete: 'synclife:secure:delete',
  secureClear: 'synclife:secure:clear',
  notificationPermission: 'synclife:notify:permission',
  requestNotificationPermission: 'synclife:notify:request-permission',
  scheduleNotification: 'synclife:notify:schedule',
  cancelNotification: 'synclife:notify:cancel',
});

export type IpcChannelName = keyof typeof IPC_CHANNELS;

export interface DesktopServices {
  pickFile(acceptMimeTypes: string[]): Promise<BridgeFile | null>;
  secureStore: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
    clear(): Promise<void>;
  };
  notifications: {
    permission(): 'granted' | 'denied' | 'prompt';
    requestPermission(): 'granted' | 'denied';
    schedule(notification: LocalNotification): void;
    cancel(id: string): void;
  };
}

export type IpcHandler = (event: IpcMainInvokeEventLike, ...args: unknown[]) => Promise<BridgeResult<unknown>>;

export function senderInfo(event: IpcMainInvokeEventLike): IpcSenderInfo {
  const frame = event.senderFrame;
  return {
    webContentsId: event.sender.id,
    frameUrl: frame?.url,
    isTopFrame: frame !== null && frame !== undefined && frame.parent === null,
  };
}

function expectArgs(args: unknown[], count: number): void {
  if (args.length !== count) throw new PlatformError('invalid_argument', 'Unexpected arguments');
}

export function createIpcHandlers(
  services: DesktopServices,
  isTrusted: (event: IpcMainInvokeEventLike) => boolean,
): Record<IpcChannelName, IpcHandler> {
  const guard =
    (count: number, run: (...args: unknown[]) => Promise<unknown> | unknown): IpcHandler =>
    async (event, ...args) => {
      if (!isTrusted(event)) return errorResult('permission_denied', 'Untrusted sender');
      try {
        expectArgs(args, count);
        const value = await run(...args);
        return okResult(value === undefined ? null : value);
      } catch (error) {
        return errorToBridgeResult(error);
      }
    };

  return {
    pickFile: guard(1, (accept) => services.pickFile(normalizeAccept(accept))),
    secureGet: guard(1, (key) => {
      assertSecureKey(key);
      return services.secureStore.get(key);
    }),
    secureSet: guard(2, (key, value) => {
      assertSecureKey(key);
      assertSecureValue(value);
      return services.secureStore.set(key, value);
    }),
    secureDelete: guard(1, (key) => {
      assertSecureKey(key);
      return services.secureStore.delete(key);
    }),
    secureClear: guard(0, () => services.secureStore.clear()),
    notificationPermission: guard(0, () => services.notifications.permission()),
    requestNotificationPermission: guard(0, () => services.notifications.requestPermission()),
    scheduleNotification: guard(1, (n) => services.notifications.schedule(validateNotification(n))),
    cancelNotification: guard(1, (id) => {
      assertNotificationId(id);
      services.notifications.cancel(id);
    }),
  };
}

export function registerIpcHandlers(ipcMain: IpcMainLike, handlers: Record<IpcChannelName, IpcHandler>): void {
  for (const name of Object.keys(IPC_CHANNELS) as IpcChannelName[]) {
    ipcMain.handle(IPC_CHANNELS[name], handlers[name]);
  }
}
