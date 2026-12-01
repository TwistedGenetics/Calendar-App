// Content-Security-Policy for the desktop renderer, sent as a response header
// by the app:// protocol handler. No inline script, no inline style except
// hash-listed stylesheets, no eval, no frames, no plugins, and network access
// limited to the app origin plus an explicit list of https origins (empty
// until a backend is approved).
import { parseUrl } from './origin';

export interface CspOptions {
  /** Extra https origins the renderer may connect to (for example an approved backend). */
  connectSrc?: readonly string[];
  /**
   * SHA-256 hashes ("sha256-<base64>") of inline <style> elements the UI injects
   * (its design tokens). Lets exactly those stylesheets apply without 'unsafe-inline'.
   */
  styleHashes?: readonly string[];
}

const CSP_HASH_PATTERN = /^sha256-[A-Za-z0-9+/]{43}=$/;

export function validateCspHash(value: string): string {
  if (!CSP_HASH_PATTERN.test(value)) throw new Error('Not a sha256 CSP hash');
  return `'${value}'`;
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

export function buildContentSecurityPolicy(options: CspOptions = {}): string {
  const connect = ["'self'", ...(options.connectSrc ?? []).map(validateHttpsOrigin)];
  const style = ["'self'", ...(options.styleHashes ?? []).map(validateCspHash)];
  const directives: [string, string[]][] = [
    ['default-src', ["'none'"]],
    ['script-src', ["'self'"]],
    ['style-src', style],
    ['img-src', ["'self'", 'data:', 'blob:']],
    ['font-src', ["'self'"]],
    ['connect-src', connect],
    ['media-src', ["'none'"]],
    ['object-src', ["'none'"]],
    ['frame-src', ["'none'"]],
    ['child-src', ["'none'"]],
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
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), usb=(), serial=(), hid=(), bluetooth=(), payment=()',
    'cache-control': 'no-store',
  };
}
