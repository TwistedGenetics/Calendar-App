// Builds PlatformServices for the native shell from the real Capacitor modules.
// The modules are passed in (rather than imported here) so this file compiles
// and is tested without Capacitor installed. Intended use in the mobile web
// entry, once the plugins are installed (see apps/mobile/README.md):
//
//   import { Capacitor } from '@capacitor/core';
//   import { Camera } from '@capacitor/camera';
//   import { FilePicker } from '@capawesome/capacitor-file-picker';
//   import { SecureStorage } from '@aparajita/capacitor-secure-storage';
//   import { LocalNotifications } from '@capacitor/local-notifications';
//   const platform = createMobilePlatform({ Capacitor, Camera, FilePicker, SecureStorage, LocalNotifications });
import type { PlatformServices } from '@synclife/contracts';
import {
  createCapacitorPlatform,
  createWebPlatform,
  type CapacitorCameraPlugin,
  type CapacitorFilePickerPlugin,
  type CapacitorLocalNotificationsPlugin,
  type CapacitorPlatformOptions,
  type CapacitorSecureStoragePlugin,
} from '@synclife/platform';

export interface CapacitorCoreLike {
  getPlatform(): string;
  isNativePlatform(): boolean;
}

export interface MobileModules {
  Capacitor: CapacitorCoreLike;
  Camera?: CapacitorCameraPlugin;
  FilePicker: CapacitorFilePickerPlugin;
  SecureStorage: CapacitorSecureStoragePlugin;
  LocalNotifications: CapacitorLocalNotificationsPlugin;
}

/**
 * Native iOS/Android: the Capacitor adapter (Keychain/Keystore storage, OS
 * notifications, camera). Anywhere else (a browser opening the same bundle):
 * the web adapter, because the plugins' web fallbacks keep data in localStorage.
 */
export function createMobilePlatform(modules: MobileModules, options: CapacitorPlatformOptions = {}): PlatformServices {
  if (!modules.Capacitor.isNativePlatform()) return createWebPlatform(options);
  return createCapacitorPlatform(
    {
      platform: modules.Capacitor.getPlatform(),
      ...(modules.Camera ? { camera: modules.Camera } : {}),
      filePicker: modules.FilePicker,
      secureStorage: modules.SecureStorage,
      localNotifications: modules.LocalNotifications,
    },
    options,
  );
}
