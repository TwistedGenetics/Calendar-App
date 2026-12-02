// Rota import services for the UI: the real @synclife/rota-import adapter, the
// signed-in user's template, and the on-device OCR engine when the runtime has one.
//
// INTEGRATION SEAM (lead / Stream E): native text recognition (Vision on Apple
// platforms, ML Kit on Android) reaches the UI as an `OcrEngine` from
// @synclife/rota-import. Register it at start-up with `registerOcrEngine(engine)`
// (for example from the mobile or desktop entry file), or expose it on the
// PlatformServices object as `ocrEngine`; the UI picks it up automatically. Without
// one, photos are refused with an explanation and the sample rota still runs the
// real pipeline from a synthetic OCR document.
import type { PlatformServices, RotaTemplate, UserId } from '@synclife/contracts';
import { browserOcrEnvironment, parseOcrMeta } from '@synclife/platform';
import { createBrowserImagePreparer, createCanvasImageDecoder, createRotaAdapter, isLocalScriptUrl, sha256Hex, type ImageDecoder, type ImagePreparer, type OcrEngine, type RotaImportAdapter } from '@synclife/rota-import';
import { SHIFT_TEMPLATE } from '../data/demo';
import { minutesToTime } from '../domain/zoned';

let registered: OcrEngine | null = null;

export function registerOcrEngine(engine: OcrEngine | null): void {
  registered = engine;
}

function isOcrEngine(x: unknown): x is OcrEngine {
  return typeof x === 'object' && x !== null && typeof (x as OcrEngine).recognize === 'function' && typeof (x as OcrEngine).name === 'string';
}

/** The runtime's OCR engine: registered explicitly, or offered by the platform services. */
export function findOcrEngine(platform?: PlatformServices): OcrEngine | null {
  if (registered) return registered;
  const candidate = (platform as unknown as Record<string, unknown> | undefined)?.ocrEngine;
  return isOcrEngine(candidate) ? candidate : null;
}

export function createUiRotaAdapter(platform?: PlatformServices, imageDecoder: ImageDecoder | null = platformImageDecoder()): { adapter: RotaImportAdapter; engine: OcrEngine | null } {
  const engine = findOcrEngine(platform);
  // With an engine, photos are preprocessed first (Stream D benchmark: 210/231 exact entries with it, 11/231 without).
  return { adapter: createRotaAdapter(engine ? { ocrEngine: engine, ...(imageDecoder ? { imageDecoder } : {}) } : {}), engine };
}

/**
 * The browser / WebView / Electron image decoder (createImageBitmap + canvas), so photos are
 * straightened and evened out before recognition (docs/rota-import/OCR-ENGINES.md). Null where
 * the runtime has none (Node tests): images then go to the engine as they are.
 */
export function platformImageDecoder(): ImageDecoder | null {
  return typeof (globalThis as { createImageBitmap?: unknown }).createImageBitmap === 'function' ? createCanvasImageDecoder() : null;
}

/** Page schemes where the shells serve the OCR folder from the app's own origin (as @synclife/platform). */
const SCHEMES_WITH_OCR = new Set(['https:', 'http:', 'app:', 'capacitor:']);

/**
 * Photo preparation (decode, straighten, clean) in a worker, off the page's thread (ISS-050):
 * where the shell ships the OCR folder (the PWA and desktop builds, <meta name="synclife-ocr">),
 * a second instance of the same rota-ocr-worker.js prepares each photo, and an aborted read
 * terminates it at once. Nothing starts until the first photo. Null elsewhere (no folder, no
 * workers, Node tests): photos are then prepared on the page in short steps with
 * platformImageDecoder(), as before. The worker preparer itself also falls back to the page
 * when its script cannot load.
 */
export function platformImagePreparer(globalObject: object = globalThis): ImagePreparer | null {
  const env = browserOcrEnvironment(globalObject);
  if (!env || !env.capable) return null;
  const config = parseOcrMeta(env.readMeta());
  if (!config) return null;
  let folder: URL;
  try {
    const page = new URL(env.pageUrl);
    folder = new URL(config.path, env.baseUrl);
    if (!SCHEMES_WITH_OCR.has(page.protocol) || !isLocalScriptUrl(folder.href, page.href)) return null;
  } catch {
    return null;
  }
  return createBrowserImagePreparer({ assetBase: folder.href, createWorker: env.createWorker });
}

/** Stable UUID-shaped template ID per user (the template belongs to the user, not the device). */
function templateId(userId: UserId): string {
  const h = sha256Hex(`synclife-ui-template:${userId}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * The user's rota template: the demo employer's codes (Day / Late / Night / OFF / AL)
 * and how their name appears on rotas. User-editable templates are a later phase.
 */
export function templateFor(userId: UserId, displayName: string, zone: string): RotaTemplate {
  const first = displayName.trim().split(/\s+/)[0] ?? displayName;
  const aliases = [...new Set([displayName.trim(), `${first} R.`].filter(Boolean))];
  return {
    id: templateId(userId),
    ownerId: userId,
    name: SHIFT_TEMPLATE.name,
    personAliases: aliases,
    zone,
    shared: false,
    codes: SHIFT_TEMPLATE.codes.map((c) => ({
      code: c.code,
      label: c.title,
      kind: c.kind,
      ...(c.start !== null ? { start: minutesToTime(c.start) } : {}),
      ...(c.end !== null ? { end: minutesToTime(c.end) } : {}),
      ...(c.kind === 'shift' ? { breakMinutes: c.breakMinutes } : {}),
    })),
  };
}
