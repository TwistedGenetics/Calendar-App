// The app's own origin. The UI bundle is served from app://synclife/ by a
// custom protocol handler (never file://), so every security decision can
// compare against one fixed origin.

export const APP_SCHEME = 'app';
export const APP_HOST = 'synclife';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
export const APP_ENTRY_URL = `${APP_ORIGIN}/index.html`;

/** Privileges for registerSchemesAsPrivileged: a standard, secure origin without CORS or streaming. */
export const APP_SCHEME_PRIVILEGES = Object.freeze({
  standard: true,
  secure: true,
  supportFetchAPI: true,
  corsEnabled: false,
  stream: false,
});

export function parseUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string' || value.length > 4096) return undefined;
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

/** True for app://synclife and anything below it, with no credentials or port. */
export function isAppUrl(value: unknown): boolean {
  const url = parseUrl(value);
  return (
    url !== undefined &&
    url.protocol === `${APP_SCHEME}:` &&
    url.hostname === APP_HOST &&
    url.port === '' &&
    url.username === '' &&
    url.password === ''
  );
}
