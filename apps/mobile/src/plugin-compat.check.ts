// Type-level check of the minimal plugin interfaces in @synclife/platform and the
// local config type against the real Capacitor packages. Excluded from the
// normal typecheck because the packages are not installed yet. After install:
//   node_modules/.bin/tsc --noEmit -p apps/mobile/tsconfig.plugins-check.json
// Any error here means an interface drifted from the installed plugin version.
import type { CapacitorConfig } from '@capacitor/cli';
import type { Capacitor } from '@capacitor/core';
import type { Camera } from '@capacitor/camera';
import type { LocalNotifications } from '@capacitor/local-notifications';
import type { FilePicker } from '@capawesome/capacitor-file-picker';
import type { SecureStorage } from '@aparajita/capacitor-secure-storage';
import type { Directory, Filesystem } from '@capacitor/filesystem';
import type { TextRecognition } from '@capacitor-mlkit/text-recognition';
import type { MobileCapacitorConfig } from './capacitor-config-types';
import type { MobileModules, MobileOcrModules } from './mobile-platform';
import type { CACHE_DIRECTORY } from './ocr/scratch-files';
import type { FilesystemLike } from './ocr/types';

export const modulesCompat = (m: {
  Capacitor: typeof Capacitor;
  Camera: typeof Camera;
  FilePicker: typeof FilePicker;
  SecureStorage: typeof SecureStorage;
  LocalNotifications: typeof LocalNotifications;
}): MobileModules => m;

export const configCompat = (c: MobileCapacitorConfig): CapacitorConfig => c;

// On-device OCR (Android): the plugins must satisfy the local interfaces.
export const ocrCompat = (m: { Capacitor: typeof Capacitor; TextRecognition: typeof TextRecognition }): Omit<MobileOcrModules, 'Filesystem'> => m;
// Scratch files: the real Filesystem takes the calls we make. Its `directory` is the
// Directory enum, and the string the bridge is sent ('CACHE') is one of its values.
export const filesystemCompat = (f: typeof Filesystem): FilesystemLike<Directory> => f;
export const cacheDirectoryCompat = (d: typeof CACHE_DIRECTORY): `${Directory}` => d;
