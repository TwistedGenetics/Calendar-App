// Mobile shell: registers the on-device rota text recogniser (Apple Vision on iOS,
// Google ML Kit on Android) with the UI (ISS-029; approved in principle, pending the
// owner's dependency approval and real-device tests).
//
// Bundled by scripts/build-web.ts into dist/web/native-shell.js and loaded (deferred)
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
import type { OcrEngine } from '@synclife/contracts';
import { installNativeOcrEngine } from '@synclife/platform';
import { nativePlatform, nativePlugin } from './native-bridge';
import { createCapacitorScratchFiles, createNativeOcrEngine, type FilesystemLike, type MlKitTextRecognitionPlugin, type VisionTextRecognitionPlugin } from './ocr';

export { nativePlugin, type CapacitorBridgeLike } from './native-bridge';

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

/** One recognition, without content: for device-test diagnostics (native-shell.ts). */
export interface OcrObservation {
  engine: string;
  ms: number;
  /** Encoded image size, rounded to 100 KB. */
  kb: number;
  ok: boolean;
  words: number;
  reason: string | null;
}

/** Installs the native engine when this is the iOS/Android app and its plugins exist. */
export function registerNativeOcr(globalObject: object = globalThis, observe?: (o: OcrObservation) => void): NativeOcrStatus {
  const native = nativePlatform(globalObject);
  if (!native.ok) return { registered: false, reason: native.reason };
  const { cap, platform } = native;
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
    reportsConfidence: engine.reportsConfidence,
    ...(engine.acceptsMimeTypes ? { acceptsMimeTypes: engine.acceptsMimeTypes } : {}),
    async recognize(image, options) {
      await purged;
      const started = Date.now();
      const result = await engine.recognize(image, options?.signal ? { signal: options.signal } : {});
      if (observe) {
        try {
          observe({
            engine: engine.name,
            ms: Date.now() - started,
            kb: Math.round((image?.bytes?.length ?? 0) / 102_400) * 100,
            ok: result.ok,
            words: result.ok ? result.value.words.length : 0,
            reason: result.ok ? null : (result.error.reason ?? result.error.code),
          });
        } catch {
          /* diagnostics never affect reading */
        }
      }
      return result;
    },
  };
  if (!installNativeOcrEngine(globalObject, facade)) return { registered: false, reason: 'already-registered' };
  purged = scratch.purgeAll().catch(() => undefined);
  return { registered: true, platform, engine: engine.name };
}
