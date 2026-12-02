// Electron main process (bundled to dist/main.cjs). Wires the pure, tested
// security modules into Electron. The built UI is copied to dist/ui and served
// from app://synclife/ by a custom protocol (never file://).
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { defaultTimerApi } from '@synclife/platform';
import type { BrowserWindowLike, ElectronMainModule, WebContentsLike } from './electron-api';
import { pickFileWithDialog } from './file-dialog';
import { createIpcHandlers, registerIpcHandlers, senderInfo, type DesktopServices } from './ipc';
import { createNotificationCenter } from './notification-center';
import { createAppProtocolHandler } from './protocol';
import { createEncryptedStore } from './secure-store';
import { buildContentSecurityPolicy, connectOriginsFromBuild } from './security/csp';
import { APP_ENTRY_URL, APP_SCHEME, APP_SCHEME_PRIVILEGES } from './security/origin';
import {
  decideNavigation,
  decideWindowOpen,
  DEFAULT_EXTERNAL_LINK_HOSTS,
  isAllowedRequest,
  isPermissionAllowed,
  isTrustedIpcSender,
} from './security/policies';
import { createMainWindowOptions } from './security/window-options';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const electron = require('electron') as ElectronMainModule;
const { app, BrowserWindow, protocol, session, ipcMain, dialog, safeStorage, shell, Notification, nativeTheme } = electron;

/** Set by scripts/build.mjs: true when dist/ui/ocr ships on-device OCR (default; --no-ocr turns it off). */
declare const __SYNCLIFE_DESKTOP_OCR__: boolean;
/** Set by scripts/build.mjs: the household server origins from --connect-src (default none). */
declare const __SYNCLIFE_DESKTOP_CONNECT__: unknown;

const UI_ROOT = path.join(__dirname, 'ui');
const PRELOAD_PATH = path.join(__dirname, 'preload.cjs');
/** The household server (https origins) chosen at build time; none by default, so only the demo works. */
const CONNECT_ORIGINS: string[] = connectOriginsFromBuild(typeof __SYNCLIFE_DESKTOP_CONNECT__ === 'undefined' ? undefined : __SYNCLIFE_DESKTOP_CONNECT__);
const EXTERNAL_LINK_HOSTS = DEFAULT_EXTERNAL_LINK_HOSTS;
/** ADR-014: 'wasm-unsafe-eval' and the ocr/ folder only in builds that include OCR. */
const OCR_ENABLED = __SYNCLIFE_DESKTOP_OCR__ === true;
const CSP = buildContentSecurityPolicy({ connectSrc: CONNECT_ORIGINS, ocr: OCR_ENABLED });

// Must run before the app is ready.
protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { ...APP_SCHEME_PRIVILEGES } }]);
app.enableSandbox();

let mainWindow: BrowserWindowLike | null = null;
const trustedWebContentsIds = new Set<number>();

function openExternal(url: string): void {
  shell.openExternal(url).catch(() => undefined);
}

/** Applied to every web contents the app ever creates. */
function hardenWebContents(contents: WebContentsLike): void {
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (decideWindowOpen(url, EXTERNAL_LINK_HOSTS) === 'open-external') openExternal(url);
    return { action: 'deny' };
  });
  const onNavigate = (event: { preventDefault(): void; url?: string }, url: string) => {
    const target = event.url ?? url;
    const decision = decideNavigation(target, EXTERNAL_LINK_HOSTS);
    if (decision === 'allow') return;
    event.preventDefault();
    if (decision === 'open-external') openExternal(target);
  };
  contents.on('will-navigate', onNavigate);
  contents.on('will-redirect', onNavigate);
}

/** ADR-020: 'os' only when safeStorage can really encrypt (macOS Keychain); the renderer otherwise keeps secrets in memory. */
function secureProtection(): 'os' | 'memory' {
  try {
    return safeStorage.isEncryptionAvailable() ? 'os' : 'memory';
  } catch {
    return 'memory';
  }
}

function createMainWindow(): void {
  const window = new BrowserWindow(
    createMainWindowOptions({ preloadPath: PRELOAD_PATH, isPackaged: app.isPackaged, darkMode: nativeTheme.shouldUseDarkColors, secureProtection: secureProtection() }),
  );
  const id = window.webContents.id;
  trustedWebContentsIds.add(id);
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => {
    trustedWebContentsIds.delete(id);
    if (mainWindow === window) mainWindow = null;
  });
  mainWindow = window;
  window.loadURL(APP_ENTRY_URL).catch(() => undefined);
}

function focusMainWindow(): void {
  if (!mainWindow) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
}

function createServices(): DesktopServices {
  const secureStore = createEncryptedStore({
    filePath: path.join(app.getPath('userData'), 'secure-storage.json'),
    safeStorage,
    fs: {
      readFile: (p) => readFile(p, 'utf8'),
      writeFile: async (p, data, options) => {
        await mkdir(path.dirname(p), { recursive: true, mode: 0o700 });
        await writeFile(p, data, options);
      },
      rename,
      unlink,
    },
  });
  const notifications = createNotificationCenter({
    isSupported: () => Notification.isSupported(),
    create: ({ title, body }) => new Notification({ title, body, silent: false }),
    timers: defaultTimerApi(),
    onClick: focusMainWindow,
  });
  return {
    pickFile: (accept) => {
      const parent = mainWindow;
      if (!parent) return Promise.resolve(null);
      return pickFileWithDialog(
        {
          showOpenDialog: (options) => dialog.showOpenDialog(parent, options),
          stat,
          readFile: (p) => readFile(p),
        },
        accept,
      );
    },
    secureStore,
    notifications,
  };
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', focusMainWindow);
  app.on('web-contents-created', (_event, contents) => hardenWebContents(contents));
  app.on('window-all-closed', () => {
    // macOS convention: stay in the Dock (scheduled reminders keep working).
    if (process.platform !== 'darwin') app.quit();
  });

  app
    .whenReady()
    .then(() => {
      const ses = session.defaultSession;
      ses.setPermissionRequestHandler((_wc, permission, callback, details) =>
        callback(isPermissionAllowed(permission, details?.requestingUrl)),
      );
      ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => isPermissionAllowed(permission, requestingOrigin));
      ses.setDevicePermissionHandler(() => false);
      ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) =>
        callback({ cancel: !isAllowedRequest(details.url, { connectOrigins: CONNECT_ORIGINS, allowDevtools: !app.isPackaged }) }),
      );
      protocol.handle(APP_SCHEME, createAppProtocolHandler({ rootDir: UI_ROOT, csp: CSP, ocrAssets: OCR_ENABLED, readFile: (p) => readFile(p) }));
      registerIpcHandlers(
        ipcMain,
        createIpcHandlers(createServices(), (event) => isTrustedIpcSender(senderInfo(event), trustedWebContentsIds)),
      );
      createMainWindow();
      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
      });
    })
    .catch(() => app.quit());
}
