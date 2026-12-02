// Content-Security-Policy for the Capacitor shell (iOS WKWebView, Android WebView),
// ISS-053. Delivered as a <meta> tag in dist/web/index.html, because Capacitor serves the
// files itself and sets no response CSP. As strict as the PWA's: no inline code, no
// eval, no frames or plugins, scripts and workers only from the app, network only to the
// app and the approved household server. 'wasm-unsafe-eval' only in builds that ship the
// WebAssembly OCR fallback (ADR-014); never 'unsafe-eval' or 'unsafe-inline'.
//
// How Capacitor 8.6.3 gets its bridge in (read from its source) and why no hash, nonce or
// 'unsafe-inline' is needed:
//   iOS:     WKUserScript at document start (JSExport.swift): user scripts are not subject
//            to the page's CSP. Native -> page calls use evaluateJavaScript (also exempt).
//   Android: WebViewCompat.addDocumentStartJavaScript when the WebView supports
//            DOCUMENT_START_SCRIPT (Bridge.java): exempt like a user script. Older WebViews:
//            JSInjector puts an inline <script> immediately after "<head>", BEFORE this meta
//            tag; a <meta> policy only governs what follows it, so that one script runs and
//            everything after it is checked. Native -> page uses WebMessageListener
//            postMessage or evaluateJavascript (exempt). native-bridge.ts itself has no eval,
//            new Function or script injection.
// App origins: iOS capacitor://<hostname>, Android https://<hostname> (androidScheme
// https), hostname "localhost" by default. 'self' is each platform's own origin; the iOS
// origin is also listed explicitly so the policy does not depend on how WebKit matches
// 'self' for a custom scheme (a device test confirms either way).

export interface MobileAppOrigins {
  /** iOS document origin, e.g. capacitor://localhost */
  ios: string;
  /** Android document origin, e.g. https://localhost */
  android: string;
}

export interface MobileCspOptions {
  /** Ships the WebAssembly OCR fallback (dist/web/ocr): adds only 'wasm-unsafe-eval'. */
  ocr?: boolean;
  /** Approved household server origins (bare https origins), set at build time. */
  connectSrc?: readonly string[];
  origins?: MobileAppOrigins;
}

const HTTPS_ORIGIN = /^https:\/\/[a-z0-9.-]+(?::\d{1,5})?$/;
const HOSTNAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** The document origins Capacitor uses for a config (defaults: capacitor://localhost, https://localhost). */
export function appOriginsFromConfig(config: { server?: { hostname?: string; iosScheme?: string; androidScheme?: string } }): MobileAppOrigins {
  const hostname = config.server?.hostname ?? 'localhost';
  const iosScheme = config.server?.iosScheme ?? 'capacitor';
  const androidScheme = config.server?.androidScheme ?? 'https';
  if (!HOSTNAME.test(hostname) || !/^[a-z][a-z0-9+.-]*$/.test(iosScheme) || (androidScheme !== 'https' && androidScheme !== 'http')) {
    throw new Error('Unexpected Capacitor server settings for the CSP');
  }
  if (androidScheme !== 'https') throw new Error('androidScheme must be https (cleartext is off)');
  return { ios: `${iosScheme}://${hostname}`, android: `${androidScheme}://${hostname}` };
}

export const DEFAULT_APP_ORIGINS: MobileAppOrigins = Object.freeze({ ios: 'capacitor://localhost', android: 'https://localhost' });

export function buildMobileCsp(options: MobileCspOptions = {}): string {
  const origins = options.origins ?? DEFAULT_APP_ORIGINS;
  const app = ["'self'", origins.ios];
  const connect = ["'self'", origins.ios, origins.android];
  for (const origin of options.connectSrc ?? []) {
    if (!HTTPS_ORIGIN.test(origin)) throw new Error(`Not a bare https origin: ${origin}`);
    if (!connect.includes(origin)) connect.push(origin);
  }
  const directives: [string, string[]][] = [
    ['default-src', ["'none'"]],
    ['script-src', options.ocr ? [...app, "'wasm-unsafe-eval'"] : app],
    ['style-src', app],
    ['img-src', [...app, 'data:', 'blob:']],
    ['font-src', app],
    ['connect-src', connect],
    ['media-src', ["'none'"]],
    ['object-src', ["'none'"]],
    ['frame-src', ["'none'"]],
    ['child-src', ["'none'"]],
    ['worker-src', app],
    ['manifest-src', ["'none'"]],
    ['base-uri', ["'none'"]],
    ['form-action', ["'none'"]],
  ];
  return directives.map(([name, values]) => `${name} ${values.join(' ')}`).join('; ');
}
