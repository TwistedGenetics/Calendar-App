// app:// protocol: serves the built UI bundle from one directory with
// path-traversal protection, a fixed MIME allow-list and security headers.
// Builds with on-device OCR also serve dist/ui/ocr/ (worker, Tesseract core,
// .wasm as application/wasm, language data): only files directly in that folder,
// only when the build enabled it, with the same security headers (so the OCR
// worker runs under the same CSP as the page).
import path from 'node:path';
import { securityHeaders } from './security/csp';
import { APP_HOST, APP_SCHEME } from './security/origin';

export const APP_CONTENT_TYPES: Readonly<Record<string, string>> = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
});

/** Folder of the on-device OCR files (ADR-014); see packages/platform/tooling/ocr-assets.ts. */
export const OCR_DIR = 'ocr';

/** Types served only from the OCR folder, and only when the build ships OCR. */
export const OCR_ASSET_CONTENT_TYPES: Readonly<Record<string, string>> = Object.freeze({
  '.wasm': 'application/wasm',
  '.traineddata': 'application/octet-stream',
});

export interface ResolveOptions {
  /** The build ships on-device OCR: serve dist/ui/ocr/<file>. */
  ocrAssets?: boolean;
}

export type AssetResolution =
  | { ok: true; filePath: string; contentType: string }
  | { ok: false; status: 400 | 403 | 404 };

/**
 * Maps an app:// URL to a file inside rootDir. Rejects other hosts, credentials,
 * ports, undecodable or NUL/backslash paths, any ".." or dot-file segment, paths
 * resolving outside rootDir, and extensions outside the allow-list. The OCR folder
 * exists only for OCR builds, holds no subfolders, and is the only place where
 * .wasm and .traineddata are served.
 */
export function resolveAppAsset(rootDir: string, requestUrl: string, options: ResolveOptions = {}): AssetResolution {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return { ok: false, status: 400 };
  }
  if (url.protocol !== `${APP_SCHEME}:` || url.hostname !== APP_HOST || url.port || url.username || url.password) {
    return { ok: false, status: 403 };
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    return { ok: false, status: 400 };
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return { ok: false, status: 400 };
  const relative = decoded.replace(/^\/+/, '') || 'index.html';
  const segments = relative.split('/');
  if (segments.some((s) => s === '..' || s === '.' || s.startsWith('.'))) return { ok: false, status: 403 };
  const root = path.resolve(rootDir);
  const filePath = path.resolve(root, ...segments);
  if (!filePath.startsWith(root + path.sep)) return { ok: false, status: 403 };
  const extension = path.extname(filePath).toLowerCase();
  let contentType = APP_CONTENT_TYPES[extension];
  if (segments[0]?.toLowerCase() === OCR_DIR) {
    if (!options.ocrAssets || segments.length !== 2) return { ok: false, status: 404 };
    contentType ??= OCR_ASSET_CONTENT_TYPES[extension];
  }
  if (!contentType) return { ok: false, status: 404 };
  return { ok: true, filePath, contentType };
}

export interface AppProtocolDeps {
  rootDir: string;
  csp: string;
  /** Serve dist/ui/ocr/ (OCR builds only). */
  ocrAssets?: boolean;
  readFile(filePath: string): Promise<Uint8Array>;
}

const STATUS_TEXT: Record<number, string> = { 400: 'Bad Request', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 500: 'Error' };

function errorResponse(status: number, csp: string): Response {
  return new Response(STATUS_TEXT[status] ?? 'Error', {
    status,
    headers: { ...securityHeaders(csp), 'content-type': 'text/plain; charset=utf-8' },
  });
}

/** Handler for protocol.handle('app', ...). */
export function createAppProtocolHandler(deps: AppProtocolDeps): (request: { url: string; method: string }) => Promise<Response> {
  return async (request) => {
    const method = request.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') return errorResponse(405, deps.csp);
    const resolved = resolveAppAsset(deps.rootDir, request.url, { ocrAssets: deps.ocrAssets === true });
    if (!resolved.ok) return errorResponse(resolved.status, deps.csp);
    let body: Uint8Array;
    try {
      body = await deps.readFile(resolved.filePath);
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      return errorResponse(code === 'ENOENT' || code === 'EISDIR' ? 404 : 500, deps.csp);
    }
    const headers = { ...securityHeaders(deps.csp), 'content-type': resolved.contentType };
    return new Response(method === 'HEAD' ? null : new Uint8Array(body), { status: 200, headers });
  };
}
