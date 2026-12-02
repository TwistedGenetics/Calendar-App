// Content-Security-Policy for the PWA. The same directives are delivered twice:
// as a <meta> tag (works on any static host) and, where the host supports it,
// as a response header from dist/_headers, which can also forbid framing.
// Same posture as the desktop shell: no inline code, no eval, no hashes.

export interface WebCspOptions {
  /**
   * The build ships on-device OCR (ADR-014): adds 'wasm-unsafe-eval' to script-src
   * so the vendored Tesseract WebAssembly can compile. Never 'unsafe-eval' (JS eval
   * stays blocked); scripts and workers still come only from 'self'. Builds without
   * OCR keep the strict `script-src 'self'`, which also blocks WebAssembly.
   */
  ocr?: boolean;
  /** Approved https origins for the sync server (empty until hosting is approved). */
  connectSrc?: readonly string[];
}

const HTTPS_ORIGIN = /^https:\/\/[a-z0-9.-]+(?::\d{1,5})?$/;

export function buildWebCsp(options: WebCspOptions = {}, delivery: 'meta' | 'header' = 'meta'): string {
  const connect = ["'self'"];
  for (const origin of options.connectSrc ?? []) {
    if (!HTTPS_ORIGIN.test(origin)) throw new Error(`Not a bare https origin: ${origin}`);
    connect.push(origin);
  }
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
    // The service worker and the OCR worker load from the app's own origin only (no blob:, data: or CDN).
    ['worker-src', ["'self'"]],
    ['manifest-src', ["'self'"]],
    ['base-uri', ["'none'"]],
    ['form-action', ["'none'"]],
  ];
  // frame-ancestors is ignored (with a console warning) in a <meta> policy, so it is header-only.
  if (delivery === 'header') directives.push(['frame-ancestors', ["'none'"]]);
  return directives.map(([name, values]) => `${name} ${values.join(' ')}`).join('; ');
}
