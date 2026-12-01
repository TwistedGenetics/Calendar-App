// app:// protocol: serves the built UI bundle from one directory with
// path-traversal protection, a fixed MIME allow-list and security headers.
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
  '.txt': 'text/plain; charset=utf-8',
});

export type AssetResolution =
  | { ok: true; filePath: string; contentType: string }
  | { ok: false; status: 400 | 403 | 404 };

/**
 * Maps an app:// URL to a file inside rootDir. Rejects other hosts, credentials,
 * ports, undecodable or NUL/backslash paths, any ".." or dot-file segment, paths
 * resolving outside rootDir, and extensions outside the allow-list.
 */
export function resolveAppAsset(rootDir: string, requestUrl: string): AssetResolution {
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
  const contentType = APP_CONTENT_TYPES[path.extname(filePath).toLowerCase()];
  if (!contentType) return { ok: false, status: 404 };
  return { ok: true, filePath, contentType };
}

export interface AppProtocolDeps {
  rootDir: string;
  csp: string;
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
    const resolved = resolveAppAsset(deps.rootDir, request.url);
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
