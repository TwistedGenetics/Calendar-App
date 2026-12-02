// Turns the UI's index.html into the PWA entry page by inserting tags at fixed
// anchors. Fails loudly if an anchor is missing (the UI page changed shape) or
// if the page carries inline code, which the hash-free CSP would block.
import type { ThemeColors } from './theme-color';

export const ANCHORS = {
  charset: '<meta charset="utf-8" />',
  stylesheet: '<link rel="stylesheet" href="./app.css" />',
  appScript: '<script defer src="./app.js"></script>',
} as const;

export const PWA_SCRIPT_TAG = '<script defer src="./pwa.js"></script>';

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Problems a hash-free `script-src 'self'; style-src 'self'` policy would silently block. */
export function findInlineCode(html: string): string[] {
  const problems: string[] = [];
  if (/<style[\s>]/i.test(html)) problems.push('inline <style>');
  if (/\sstyle\s*=/i.test(html)) problems.push('style attribute');
  if (/<[^>]+\son[a-z]+\s*=/i.test(html)) problems.push('inline event handler');
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (!/\ssrc\s*=/i.test(m[1] ?? '') || (m[2] ?? '').trim() !== '') problems.push('inline <script>');
  }
  return problems;
}

export interface PwaHeadOptions {
  csp: string;
  colors: ThemeColors;
  appName: string;
  /**
   * Content of <meta name="synclife-ocr"> for builds that ship on-device OCR
   * (packages/platform/src/ocr.ts reads it at run time; app.js is unchanged).
   */
  ocrMeta?: string;
}

export function transformIndexHtml(html: string, options: PwaHeadOptions): string {
  for (const [name, anchor] of Object.entries(ANCHORS)) {
    if (html.split(anchor).length !== 2) throw new Error(`UI index.html: expected exactly one ${name} anchor ${anchor}`);
  }
  if (html.includes('rel="manifest"') || html.includes('./pwa.js') || /http-equiv="Content-Security-Policy"/i.test(html) || html.includes('name="synclife-ocr"')) {
    throw new Error('UI index.html already has PWA tags');
  }
  const inline = findInlineCode(html);
  if (inline.length) throw new Error(`UI index.html has ${inline.join(', ')}; the PWA CSP allows none`);
  const name = escapeAttr(options.appName);
  // The CSP comes first so it governs everything after it.
  const ocr = options.ocrMeta ? `\n    <meta name="synclife-ocr" content="${escapeAttr(options.ocrMeta)}" />` : '';
  const csp = `${ANCHORS.charset}\n    <meta http-equiv="Content-Security-Policy" content="${escapeAttr(options.csp)}" />${ocr}`;
  const head = [
    '<link rel="manifest" href="./manifest.webmanifest" />',
    `<meta name="theme-color" media="(prefers-color-scheme: light)" content="${escapeAttr(options.colors.light)}" />`,
    `<meta name="theme-color" media="(prefers-color-scheme: dark)" content="${escapeAttr(options.colors.dark)}" />`,
    '<meta name="mobile-web-app-capable" content="yes" />',
    '<meta name="apple-mobile-web-app-capable" content="yes" />',
    // Content runs under the status bar; the UI pads with env(safe-area-inset-*) (viewport-fit=cover),
    // the same layout as the Capacitor shell (contentInset: never).
    '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />',
    `<meta name="apple-mobile-web-app-title" content="${name}" />`,
    `<meta name="application-name" content="${name}" />`,
    '<meta name="format-detection" content="telephone=no" />',
    '<link rel="icon" href="./icons/icon.svg" type="image/svg+xml" />',
    '<link rel="icon" href="./icons/favicon-32.png" sizes="32x32" type="image/png" />',
    '<link rel="apple-touch-icon" href="./icons/apple-touch-icon.png" />',
  ]
    .map((tag) => `${tag}\n    `)
    .join('');
  return html
    .replace(ANCHORS.charset, () => csp)
    .replace(ANCHORS.stylesheet, () => `${head}${ANCHORS.stylesheet}`)
    .replace(ANCHORS.appScript, () => `${PWA_SCRIPT_TAG}\n    ${ANCHORS.appScript}`);
}
