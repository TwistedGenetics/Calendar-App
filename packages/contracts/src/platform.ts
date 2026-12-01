// Platform services contract (implemented by packages/platform for web, Electron
// and Capacitor). The UI talks to these, never to native APIs directly.
import type { Instant } from './primitives';

export interface PickedFile {
  name: string;
  mimeType: string;
  size: number;
  bytes(): Promise<Uint8Array>;
}

export interface SecureStorage {
  /** Platform keychain/keystore where available. Web falls back to memory only (never localStorage for tokens). */
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
}

export interface LocalNotification {
  id: string;
  title: string;
  body: string;
  at: Instant;
  /** hide-details shows a generic message on the lock screen. */
  privacy: 'hide-details' | 'show';
}

export interface NotificationService {
  permission(): Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission(): Promise<'granted' | 'denied'>;
  schedule(notification: LocalNotification): Promise<void>;
  cancel(id: string): Promise<void>;
}

export interface PlatformServices {
  kind: 'web' | 'electron' | 'ios' | 'android';
  pickFile(options: { accept: string[] }): Promise<PickedFile | null>;
  /** Undefined where no camera is available. */
  capturePhoto?(): Promise<PickedFile | null>;
  secureStorage: SecureStorage;
  notifications: NotificationService;
}
