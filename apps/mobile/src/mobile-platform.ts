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
//
// On-device OCR for rota photos: the shell registers it with the UI automatically through
// dist/web/native-ocr.js (src/native-ocr-entry.ts, feature-detected). Direct use:
//   import { Filesystem } from '@capacitor/filesystem';
//   import { TextRecognition } from '@capacitor-mlkit/text-recognition';        // Android
//   import { registerPlugin } from '@capacitor/core';
//   const VisionTextRecognition = registerPlugin('VisionTextRecognition');      // iOS, native/ios/*.swift
//   const ocr = createMobileOcrEngine({ Capacitor, Filesystem, TextRecognition, VisionTextRecognition });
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

import { createCapacitorScratchFiles, createNativeOcrEngine, type FilesystemLike, type MlKitTextRecognitionPlugin, type NativeOcrEngine, type VisionTextRecognitionPlugin } from './ocr';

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

export interface MobileOcrModules {
  Capacitor: CapacitorCoreLike;
  Filesystem: FilesystemLike & { rmdir?(options: { path: string; directory: string; recursive: boolean }): Promise<void> };
  /** @capacitor-mlkit/text-recognition (Android). */
  TextRecognition?: MlKitTextRecognitionPlugin;
  /** The SYNC LIFE Vision plugin (iOS). */
  VisionTextRecognition?: VisionTextRecognitionPlugin;
}

/**
 * The on-device OCR engine for this device, or undefined in a browser or when the
 * plugin is missing (the rota importer then uses its own engine or manual entry).
 * Leftover scratch images from an interrupted run are purged first.
 */
export async function createMobileOcrEngine(modules: MobileOcrModules): Promise<NativeOcrEngine | undefined> {
  if (!modules.Capacitor.isNativePlatform()) return undefined;
  const scratch = createCapacitorScratchFiles(modules.Filesystem);
  await scratch.purgeAll();
  return createNativeOcrEngine({
    platform: modules.Capacitor.getPlatform(),
    scratch,
    ...(modules.TextRecognition ? { mlkit: modules.TextRecognition } : {}),
    ...(modules.VisionTextRecognition ? { vision: modules.VisionTextRecognition } : {}),
  });
}
