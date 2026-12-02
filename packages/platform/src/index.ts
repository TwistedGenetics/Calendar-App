// @synclife/platform - Stream E. Implements PlatformServices from @synclife/contracts
// for web, Electron and Capacitor. The UI talks to PlatformServices only.
import { createElectronPlatform, getElectronBridge } from './electron';
import { getNativeSecureStorage } from './native-storage';
import { findShellOcrEngine, type ShellPlatformServices } from './ocr';
import { createWebPlatform } from './web';

export const PLATFORM_PACKAGE_STATUS = 'adapters' as const;

export * from './errors';
export * from './file-types';
export * from './validation';
export * from './privacy';
export * from './scheduler';
export * from './memory-storage';
export * from './picked-file';
export * from './web';
export * from './electron';
export * from './capacitor';
export * from './ocr';
export * from './web-secure-storage';
export * from './native-storage';
export * from './install';

/**
 * Picks the adapter for the current runtime: the Electron bridge when the
 * desktop preload exposed it, otherwise the web adapter. The Capacitor adapter
 * needs its plugins injected, so the mobile entry calls createCapacitorPlatform.
 * `ocrEngine` is present only when the shell provides on-device text recognition
 * (a native engine from the mobile shell, or the OCR assets of a PWA/desktop
 * build; see ./ocr.ts). Nothing is loaded until the first photo is read.
 * `secureStorage` is the mobile shell's Keychain/Keystore store when native-shell.js
 * installed one (./native-storage.ts); its `protection` says how values are kept.
 */
export function createDefaultPlatform(globalObject: object = globalThis): ShellPlatformServices {
  const bridge = getElectronBridge(globalObject);
  const services: ShellPlatformServices = bridge ? createElectronPlatform(bridge) : createWebPlatform();
  const ocrEngine = findShellOcrEngine(globalObject);
  const nativeStorage = bridge ? null : getNativeSecureStorage(globalObject);
  // The browser's device key belongs with the browser store; native stores need none.
  const { deviceKey, ...rest } = services as ShellPlatformServices & { deviceKey?: unknown };
  const base = nativeStorage ? { ...rest, secureStorage: nativeStorage } : deviceKey ? { ...rest, deviceKey } : rest;
  return ocrEngine ? { ...base, ocrEngine } : base;
}
