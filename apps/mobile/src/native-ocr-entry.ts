// Mobile shell: registers the on-device rota text recogniser (Apple Vision on iOS,
// Google ML Kit on Android) with the UI (ISS-029; approved in principle, pending the
// owner's dependency approval and real-device tests).
//
// Bundled by scripts/build-web.ts into dist/web/native-ocr.js and loaded (deferred)
// BEFORE app.js, so createDefaultPlatform() in the unchanged UI bundle finds the
// engine on window.synclifeNativeOcr (@synclife/platform installNativeOcrEngine).
//
// Feature-detected, never assumed: outside Capacitor, on the web platform, on an
// unknown platform, or when a native plugin is not in the app, nothing is registered
// and the UI says the device cannot read photos (sample only). The plugins are
// reached through the Capacitor native bridge itself (PluginHeaders, nativePromise),
// so this works whether or not @capacitor/core's JavaScript is bundled, and it only
// calls methods the native side declares. Everything runs on the device: no network,
// no cloud OCR; the scratch copy of a photo is deleted after every call.
import { installNativeOcrEngine, type OcrEngine } from '@synclife/platform';
import { createCapacitorScratchFiles, createNativeOcrEngine, type FilesystemLike, type MlKitTextRecognitionPlugin, type VisionTextRecognitionPlugin } from './ocr';

/** What the Capacitor native bridge (injected by iOS/Android before page scripts) provides. */
export interface CapacitorBridgeLike {
  isNativePlatform?(): boolean;
  getPlatform?(): string;
  /** Native plugins compiled into the app, with their methods (set by the native side). */
  PluginHeaders?: readonly { name: string; methods?: readonly { name: string; rtype?: string }[] }[];
  nativePromise?(pluginName: string, methodName: string, options?: unknown): Promise<unknown>;
}

/** Native plugin names and the methods this shell needs (jsName on iOS, @CapacitorPlugin name on Android). */
export const NATIVE_OCR_PLUGINS = {
  /** apps/mobile/native/ios/VisionTextRecognitionPlugin.swift */
  vision: { name: 'VisionTextRecognition', methods: ['recognizeText'] },
  /** @capacitor-mlkit/text-recognition (registerPlugin('TextRecognition')) */
  mlkit: { name: 'TextRecognition', methods: ['processImage'] },
  /** @capacitor/filesystem: private scratch copy for the native call; rmdir purges leftovers. */
  filesystem: { name: 'Filesystem', methods: ['writeFile', 'deleteFile'], optional: ['rmdir'] },
} as const;

export type NativeOcrStatus =
  | { registered: true; platform: 'ios' | 'android'; engine: string }
  | { registered: false; reason: 'not-native' | 'unsupported-platform' | 'plugin-missing' | 'already-registered' };

/**
 * A minimal proxy for a native plugin: one function per declared promise method,
 * calling the bridge directly. null when the plugin or a required method is absent.
 */
export function nativePlugin<T>(cap: CapacitorBridgeLike, name: string, required: readonly string[], optional: readonly string[] = []): T | null {
  const nativePromise = cap.nativePromise;
  if (typeof nativePromise !== 'function' || !Array.isArray(cap.PluginHeaders)) return null;
  const header = cap.PluginHeaders.find((h) => h?.name === name);
  const methods: readonly { name: string; rtype?: string }[] | undefined = header?.methods;
  if (!methods || !Array.isArray(methods)) return null;
  const declared = (m: string) => methods.some((x) => x?.name === m && (x.rtype === undefined || x.rtype === 'promise'));
  if (!required.every(declared)) return null;
  const plugin: Record<string, (options?: unknown) => Promise<unknown>> = {};
  for (const method of [...required, ...optional.filter(declared)]) plugin[method] = (options) => nativePromise.call(cap, name, method, options);
  return Object.freeze(plugin) as T;
}

/** Installs the native engine when this is the iOS/Android app and its plugins exist. */
export function registerNativeOcr(globalObject: object = globalThis): NativeOcrStatus {
  const cap = (globalObject as { Capacitor?: CapacitorBridgeLike }).Capacitor;
  let native = false;
  try {
    native = typeof cap === 'object' && cap !== null && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform() === true;
  } catch {
    native = false;
  }
  if (!native || !cap) return { registered: false, reason: 'not-native' };
  const platform = cap.getPlatform?.();
  if (platform !== 'ios' && platform !== 'android') return { registered: false, reason: 'unsupported-platform' };
  const fs = nativePlugin<FilesystemLike & { rmdir?(options: { path: string; directory: string; recursive: boolean }): Promise<void> }>(
    cap,
    NATIVE_OCR_PLUGINS.filesystem.name,
    NATIVE_OCR_PLUGINS.filesystem.methods,
    NATIVE_OCR_PLUGINS.filesystem.optional,
  );
  const vision = platform === 'ios' ? nativePlugin<VisionTextRecognitionPlugin>(cap, NATIVE_OCR_PLUGINS.vision.name, NATIVE_OCR_PLUGINS.vision.methods) : null;
  const mlkit = platform === 'android' ? nativePlugin<MlKitTextRecognitionPlugin>(cap, NATIVE_OCR_PLUGINS.mlkit.name, NATIVE_OCR_PLUGINS.mlkit.methods) : null;
  if (!fs || (!vision && !mlkit)) return { registered: false, reason: 'plugin-missing' };
  const scratch = createCapacitorScratchFiles(fs);
  const engine = createNativeOcrEngine({ platform, scratch, ...(vision ? { vision } : {}), ...(mlkit ? { mlkit } : {}) });
  if (!engine) return { registered: false, reason: 'plugin-missing' };
  // Leftover scratch images from an interrupted run are removed at start; a photo is
  // only written after that has finished, so the purge can never delete it.
  let purged: Promise<void> = Promise.resolve();
  const facade: OcrEngine = {
    name: engine.name,
    async recognize(image, options) {
      await purged;
      return engine.recognize(image, options?.signal ? { signal: options.signal } : {});
    },
  };
  if (!installNativeOcrEngine(globalObject, facade)) return { registered: false, reason: 'already-registered' };
  purged = scratch.purgeAll().catch(() => undefined);
  return { registered: true, platform, engine: engine.name };
}
