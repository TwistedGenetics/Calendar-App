// Notification content privacy. With privacy 'hide-details' the real title and
// body never reach the operating system (lock screen, notification centre,
// notification history or a paired watch): a generic message is shown instead.
import type { LocalNotification } from '@synclife/contracts';

export const GENERIC_NOTIFICATION_TITLE = 'SYNC LIFE';
export const GENERIC_NOTIFICATION_BODY = 'You have a new reminder. Open SYNC LIFE to see the details.';

export interface NotificationContent {
  title: string;
  body: string;
}

/** The text that may be handed to the operating system for this notification. */
export function presentNotification(notification: Pick<LocalNotification, 'title' | 'body' | 'privacy'>): NotificationContent {
  if (notification.privacy === 'show') return { title: notification.title, body: notification.body };
  // Anything other than an explicit 'show' is treated as hidden (fail closed).
  return { title: GENERIC_NOTIFICATION_TITLE, body: GENERIC_NOTIFICATION_BODY };
}

/** A copy of the notification whose title and body are already safe to show. */
export function redactNotification(notification: LocalNotification): LocalNotification {
  return { ...notification, ...presentNotification(notification) };
}
