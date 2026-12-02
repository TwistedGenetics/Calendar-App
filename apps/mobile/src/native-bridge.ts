// The Capacitor native bridge as page script sees it, without @capacitor/core's JS.
// Capacitor 8 injects it before any page script: on iOS as WKUserScripts at document
// start; on Android with WebViewCompat.addDocumentStartJavaScript (or, on WebViews
// without DOCUMENT_START_SCRIPT, an inline <script> placed right after <head>). It sets
// window.Capacitor with isNativePlatform/getPlatform, the PluginHeaders of every native
// plugin compiled into the app, and nativePromise(plugin, method, options).
// (Read from ionic-team/capacitor 8.6.3: core/native-bridge.ts, ios/Capacitor/Capacitor/
// JSExport.swift, android/.../Bridge.java and JSInjector.java.)

export interface CapacitorBridgeLike {
  isNativePlatform?(): boolean;
  getPlatform?(): string;
  /** Native plugins compiled into the app, with their methods (set by the native side). */
  PluginHeaders?: readonly { name: string; methods?: readonly { name: string; rtype?: string }[] }[];
  nativePromise?(pluginName: string, methodName: string, options?: unknown): Promise<unknown>;
}

export type NativePlatformCheck = { ok: true; cap: CapacitorBridgeLike; platform: 'ios' | 'android' } | { ok: false; reason: 'not-native' | 'unsupported-platform' };

/** The bridge, when this page runs inside the iOS or Android app. */
export function nativePlatform(globalObject: object): NativePlatformCheck {
  const cap = (globalObject as { Capacitor?: CapacitorBridgeLike }).Capacitor;
  let native = false;
  try {
    native = typeof cap === 'object' && cap !== null && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform() === true;
  } catch {
    native = false;
  }
  if (!native || !cap) return { ok: false, reason: 'not-native' };
  let platform: unknown;
  try {
    platform = cap.getPlatform?.();
  } catch {
    platform = undefined;
  }
  if (platform !== 'ios' && platform !== 'android') return { ok: false, reason: 'unsupported-platform' };
  return { ok: true, cap, platform };
}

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
