// Platform services contract (implemented by packages/platform for web, Electron
// and Capacitor). The UI talks to these, never to native APIs directly.
import type { Instant } from './primitives';
import type { OcrEngine } from './rota';

export interface PickedFile {
  name: string;
  mimeType: string;
  size: number;
  bytes(): Promise<Uint8Array>;
}

export interface SecureStorage {
  /**
   * v0.3 (ADR-020): how stored values are protected. 'hardware': Secure Enclave / StrongBox-backed;
   * 'os': Keychain, Keystore or Electron safeStorage; 'non-extractable-key': values wrapped by a
   * non-extractable WebCrypto key (PWA); 'memory': nothing persists. Absent means 'memory'.
   * The UI offers "stay signed in" only when this is not 'memory'.
   */
  readonly protection?: 'hardware' | 'os' | 'non-extractable-key' | 'memory';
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
  /** v0.3 (platform-005): on-device text recognition, present only where the shell provides it. */
  ocrEngine?: OcrEngine;
  /** v0.3 (platform-004): installable web app state and actions (PWA only). */
  install?: AppInstallService;
}

/** v0.3 (platform-004) */
export interface AppInstallState {
  /** Running as an installed app (display-mode standalone). */
  standalone: boolean;
  /** The browser offers an install prompt now. */
  installAvailable: boolean;
  /** Where installation is manual (iOS Safari: Share, then Add to Home Screen). */
  manualInstallHint: 'ios-share-menu' | null;
  /** The app shell is cached and works offline. */
  offlineReady: boolean;
  /** A newer version is waiting. */
  updateAvailable: boolean;
}

/** v0.3 (platform-004) */
export interface AppInstallService {
  getState(): AppInstallState;
  subscribe(listener: (state: AppInstallState) => void): () => void;
  promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'>;
  /** Activates the waiting version and reloads once it takes over; false when none is waiting. */
  applyUpdate(): Promise<boolean>;
}
