// Entry of dist/web/native-shell.js (scripts/build-web.ts): runs once, before app.js,
// in the Capacitor web view, and registers what the native app provides. Each part is
// feature-detected and does nothing outside the app or without its plugin:
//   - Keychain / Keystore secure storage: native-storage-entry.ts
//   - on-device OCR (Apple Vision / ML Kit): native-ocr-entry.ts
// Device-test builds (build-web.ts --diagnostics) also record what happened, WITHOUT any
// content (no words, images, keys, values or tokens), on window.synclifeDiagnostics for
// Safari Web Inspector / chrome://inspect (docs/platform/DEVICE-TEST-PLAN.md). Writes no logs.
import { registerNativeOcr, type OcrObservation } from './native-ocr-entry';
import { registerNativeSecureStorage } from './native-storage-entry';

export const DIAGNOSTICS_META = 'synclife-diagnostics';
export const DIAGNOSTICS_GLOBAL = 'synclifeDiagnostics';
const MAX_EVENTS = 50;

export type DiagnosticEvent =
  | { at: string; event: 'shell'; platform: string; storage: string; ocr: string }
  | ({ at: string; event: 'ocr' } & OcrObservation);

/** Registers the native parts; returns the diagnostics log when the build enabled it. */
export function startNativeShell(globalObject: object = globalThis): DiagnosticEvent[] | null {
  const doc = (globalObject as { document?: { querySelector(s: string): { getAttribute(n: string): string | null } | null } }).document;
  const enabled = doc?.querySelector(`meta[name="${DIAGNOSTICS_META}"]`)?.getAttribute('content') === '1';
  const events: DiagnosticEvent[] = [];
  const record = (e: DiagnosticEvent) => {
    events.push(Object.freeze(e));
    if (events.length > MAX_EVENTS) events.shift();
  };
  const storage = registerNativeSecureStorage(globalObject);
  const ocr = registerNativeOcr(globalObject, enabled ? (o) => record({ at: new Date().toISOString(), event: 'ocr', ...o }) : undefined);
  if (!enabled) return null;
  const cap = (globalObject as { Capacitor?: { getPlatform?(): string } }).Capacitor;
  let platform = 'web';
  try {
    platform = String(cap?.getPlatform?.() ?? 'web');
  } catch {
    /* keep web */
  }
  record({
    at: new Date().toISOString(),
    event: 'shell',
    platform,
    storage: storage.registered ? `native ${storage.protection}` : storage.reason,
    ocr: ocr.registered ? ocr.engine : ocr.reason,
  });
  Object.defineProperty(globalObject, DIAGNOSTICS_GLOBAL, {
    value: Object.freeze({ events: () => events.map((e) => ({ ...e })), toJSON: () => events }),
    writable: false,
    configurable: false,
    enumerable: false,
  });
  return events;
}

startNativeShell(globalThis);
