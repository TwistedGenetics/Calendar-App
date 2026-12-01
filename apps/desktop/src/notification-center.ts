// Main-process notification scheduling. macOS has no "deliver at" API for
// Electron, so reminders are held in a timer queue and only fire while the app
// is running (it stays running in the Dock when the window is closed).
// Privacy is re-applied here as defence in depth; the renderer already redacts.
import type { LocalNotification } from '@synclife/contracts';
import { createTimerQueue, presentNotification, type TimerApi } from '@synclife/platform';
import type { NativeNotificationLike } from './electron-api';

export interface NotificationCenterDeps {
  isSupported(): boolean;
  create(content: { title: string; body: string }): NativeNotificationLike;
  timers: TimerApi;
  onClick?(): void;
}

export interface NotificationCenter {
  permission(): 'granted' | 'denied' | 'prompt';
  requestPermission(): 'granted' | 'denied';
  schedule(notification: LocalNotification): void;
  cancel(id: string): void;
  cancelAll(): void;
  pendingIds(): string[];
}

/** Shown notifications are referenced until closed so they are not garbage-collected early. */
const MAX_RETAINED = 20;

export function createNotificationCenter(deps: NotificationCenterDeps): NotificationCenter {
  const queue = createTimerQueue(deps.timers);
  const retained = new Set<NativeNotificationLike>();
  // macOS decides at first delivery and the user manages it in System Settings;
  // Electron cannot query that state, so "supported" is reported as granted.
  const state = (): 'granted' | 'denied' => (deps.isSupported() ? 'granted' : 'denied');

  return {
    permission: state,
    requestPermission: state,
    schedule(notification) {
      const content = presentNotification(notification);
      queue.schedule(notification.id, Date.parse(notification.at), () => {
        if (!deps.isSupported()) return;
        const native = deps.create(content);
        if (retained.size >= MAX_RETAINED) retained.delete(retained.values().next().value!);
        retained.add(native);
        native.on('close', () => retained.delete(native));
        native.on('click', () => deps.onClick?.());
        native.show();
      });
    },
    cancel: (id) => queue.cancel(id),
    cancelAll: () => queue.cancelAll(),
    pendingIds: () => queue.pendingIds(),
  };
}
