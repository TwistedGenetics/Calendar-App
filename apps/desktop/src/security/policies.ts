// Pure decisions for navigation, new windows, permissions, network requests and
// IPC senders. main.ts wires these into Electron; tests cover them directly.
import { isAppUrl, parseUrl } from './origin';

export type NavigationDecision = 'allow' | 'open-external' | 'deny';

/**
 * Hosts whose https links may be opened in the system browser. Empty until the
 * owner approves specific destinations (for example a help page).
 */
export const DEFAULT_EXTERNAL_LINK_HOSTS: readonly string[] = Object.freeze([]);

/** An https URL on an allow-listed host (exact match), default port, no credentials. */
export function isAllowedExternalUrl(value: string, allowedHosts: readonly string[]): boolean {
  const url = parseUrl(value);
  return (
    url !== undefined &&
    url.protocol === 'https:' &&
    url.port === '' &&
    url.username === '' &&
    url.password === '' &&
    allowedHosts.includes(url.hostname)
  );
}

/** In-window navigation: only within the app; allow-listed https goes to the system browser. */
export function decideNavigation(url: string, allowedHosts: readonly string[]): NavigationDecision {
  if (isAppUrl(url)) return 'allow';
  if (isAllowedExternalUrl(url, allowedHosts)) return 'open-external';
  return 'deny';
}

/** window.open / target=_blank: never creates an Electron window. */
export function decideWindowOpen(url: string, allowedHosts: readonly string[]): 'open-external' | 'deny' {
  return isAllowedExternalUrl(url, allowedHosts) ? 'open-external' : 'deny';
}

/**
 * Renderer permissions. Notifications go through the main process over IPC, and
 * the desktop shell has no camera, so the only grant is sanitised clipboard write
 * from the app origin. Everything else (media, geolocation, notifications,
 * HID/USB/serial, fullscreen, openExternal, ...) is denied.
 */
export const ALLOWED_RENDERER_PERMISSIONS: ReadonlySet<string> = new Set(['clipboard-sanitized-write']);

export function isPermissionAllowed(permission: string, requestingUrl: string | undefined): boolean {
  return ALLOWED_RENDERER_PERMISSIONS.has(permission) && isAppUrl(requestingUrl);
}

export interface RequestFilterOptions {
  /** https origins approved for connect-src (kept in step with the CSP). */
  connectOrigins: readonly string[];
  /** Allow devtools:// and chrome-extension:// (development builds only). */
  allowDevtools: boolean;
}

/** Network filter behind the CSP: only the app origin, inline data and approved https origins. */
export function isAllowedRequest(value: string, options: RequestFilterOptions): boolean {
  if (isAppUrl(value)) return true;
  const url = parseUrl(value);
  if (!url) return false;
  if (url.protocol === 'data:' || url.protocol === 'blob:') return true;
  if (options.allowDevtools && (url.protocol === 'devtools:' || url.protocol === 'chrome-extension:')) return true;
  if (url.protocol === 'https:' && url.username === '' && url.password === '') {
    return options.connectOrigins.includes(url.origin);
  }
  return false;
}

export interface IpcSenderInfo {
  webContentsId: number;
  frameUrl: string | undefined;
  isTopFrame: boolean;
}

/** IPC is accepted only from the top frame of a window we created, showing the app origin. */
export function isTrustedIpcSender(sender: IpcSenderInfo, trustedWebContentsIds: ReadonlySet<number>): boolean {
  return trustedWebContentsIds.has(sender.webContentsId) && sender.isTopFrame && isAppUrl(sender.frameUrl);
}
