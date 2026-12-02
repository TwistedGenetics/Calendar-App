// Content-Security-Policy for the desktop renderer, sent as a response header
// by the app:// protocol handler. No inline script or style (the UI ships its
// design tokens as static CSS, platform-002, so no hashes are needed), no eval,
// no frames, no plugins, and network access limited to the app origin plus an
// explicit list of https origins (empty until a backend is approved).
// Builds that ship on-device OCR (ADR-014) add 'wasm-unsafe-eval' to script-src
// and nothing else: workers stay 'self', JS eval stays blocked.
import { parseUrl } from './origin';

export interface CspOptions {
  /** Extra https origins the renderer may connect to (for example an approved backend). */
  connectSrc?: readonly string[];
  /**
   * The build ships on-device OCR in dist/ui/ocr: allow WebAssembly compilation
   * ('wasm-unsafe-eval', never 'unsafe-eval'). Off: the strict policy, which also
   * blocks WebAssembly.
   */
  ocr?: boolean;
}

/** Accepts only a bare https origin such as "https://api.example.com". */
export function validateHttpsOrigin(value: string): string {
  const url = parseUrl(value);
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== '' ||
    value.includes('*') ||
    value.replace(/\/$/, '') !== url.origin
  ) {
    throw new Error(`Not a bare https origin: ${value}`);
  }
  return url.origin;
}

/**
 * The household server origins compiled into main.cjs by scripts/build.mjs (--connect-src).
 * Checked again at start-up: anything but a list of bare https origins stops the app,
 * rather than silently widening or emptying connect-src. Duplicates are dropped.
 */
export function connectOriginsFromBuild(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 4 || !value.every((v) => typeof v === 'string')) {
    throw new Error('Invalid build-time connect-src list');
  }
  return [...new Set(value.map(validateHttpsOrigin))];
}

export function buildContentSecurityPolicy(options: CspOptions = {}): string {
  const connect = ["'self'", ...(options.connectSrc ?? []).map(validateHttpsOrigin)];
  const directives: [string, string[]][] = [
    ['default-src', ["'none'"]],
    ['script-src', options.ocr ? ["'self'", "'wasm-unsafe-eval'"] : ["'self'"]],
    ['style-src', ["'self'"]],
    ['img-src', ["'self'", 'data:', 'blob:']],
    ['font-src', ["'self'"]],
    ['connect-src', connect],
    ['media-src', ["'none'"]],
    ['object-src', ["'none'"]],
    ['frame-src', ["'none'"]],
    ['child-src', ["'none'"]],
    // The OCR worker (and only it) loads from the app origin; no blob:, data: or remote workers.
    ['worker-src', ["'self'"]],
    ['manifest-src', ["'self'"]],
    ['base-uri', ["'none'"]],
    ['form-action', ["'none'"]],
    ['frame-ancestors', ["'none'"]],
  ];
  return directives.map(([name, values]) => `${name} ${values.join(' ')}`).join('; ');
}

/** Response headers added to every app:// response. */
export function securityHeaders(csp: string): Record<string, string> {
  return {
    'content-security-policy': csp,
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    // Only features Chromium recognises (an unknown one, such as bluetooth, logs a console warning);
    // Web Bluetooth is refused anyway by the session's permission and device handlers (main.ts).
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), usb=(), serial=(), hid=(), payment=()',
    'cache-control': 'no-store',
  };
}
