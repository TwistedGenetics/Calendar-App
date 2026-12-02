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

/** v0.2 (platform-001): typed platform failures. `message` is safe to show. */
export type PlatformErrorCode = 'invalid_argument' | 'unsupported_type' | 'file_too_large' | 'permission_denied' | 'unavailable' | 'storage_unavailable' | 'internal';
export interface PlatformErrorShape {
  code: PlatformErrorCode;
  message: string;
}

export interface NotificationService {
  /** v0.2: true where the OS delivers scheduled notifications while the app is closed (iOS/Android); false on web and Electron. */
  readonly deliversWhenClosed?: boolean;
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
