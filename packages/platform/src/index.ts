// @synclife/platform - Stream E. Implements PlatformServices from @synclife/contracts
// for web, Electron and Capacitor. The UI talks to PlatformServices only.
import type { PlatformServices } from '@synclife/contracts';
import { createElectronPlatform, getElectronBridge } from './electron';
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

/**
 * Picks the adapter for the current runtime: the Electron bridge when the
 * desktop preload exposed it, otherwise the web adapter. The Capacitor adapter
 * needs its plugins injected, so the mobile entry calls createCapacitorPlatform.
 */
export function createDefaultPlatform(globalObject: object = globalThis): PlatformServices {
  const bridge = getElectronBridge(globalObject);
  return bridge ? createElectronPlatform(bridge) : createWebPlatform();
}
