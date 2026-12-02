// Hardened BrowserWindow options. The UI reserves a 38 px title bar
// (apps/ui: --titlebar-h 2.375rem, padding 0.9rem) and is a drag region under
// Electron; the native traffic lights are inset to sit centred in it.
import type { BrowserWindowOptionsLike } from '../electron-api';

export const TITLE_BAR_HEIGHT_PX = 38;
/** macOS traffic-light buttons are about 14 px tall: (38 - 14) / 2 = 12; x matches the UI's 0.9rem padding. */
export const TRAFFIC_LIGHT_POSITION = Object.freeze({ x: 14, y: 12 });
/** Canvas colours from apps/ui/src/theme/tokens.ts, to avoid a flash before first paint. */
export const CANVAS_DARK = '#101622';
export const CANVAS_LIGHT = '#F3F5F9';

export interface MainWindowInput {
  preloadPath: string;
  isPackaged: boolean;
  darkMode: boolean;
  /** 'os' when Electron safeStorage (macOS Keychain) can encrypt; otherwise 'memory'. */
  secureProtection: 'os' | 'memory';
}

/** The only value main passes to the preload: how secure storage will be protected (ADR-020). */
export const SECURE_PROTECTION_ARG = '--synclife-secure-protection=';

/** Reads the protection from the renderer's argv; anything unexpected means 'memory'. */
export function parseSecureProtectionArg(argv: readonly unknown[]): 'os' | 'memory' {
  const values = argv.filter((a): a is string => typeof a === 'string' && a.startsWith(SECURE_PROTECTION_ARG));
  return values.length === 1 && values[0] === `${SECURE_PROTECTION_ARG}os` ? 'os' : 'memory';
}

export function createMainWindowOptions(input: MainWindowInput): BrowserWindowOptionsLike {
  return {
    width: 1440,
    height: 900,
    // The UI switches to its mobile layout below 760 px; keep the desktop layout.
    minWidth: 800,
    minHeight: 600,
    show: false,
    title: 'SYNC LIFE',
    backgroundColor: input.darkMode ? CANVAS_DARK : CANVAS_LIGHT,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { ...TRAFFIC_LIGHT_POSITION },
    webPreferences: {
      preload: input.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      experimentalFeatures: false,
      navigateOnDragDrop: false,
      safeDialogs: true,
      devTools: !input.isPackaged,
      spellcheck: true,
      autoplayPolicy: 'document-user-activation-required',
      // Middle-click "open in new window" is also blocked by the window-open handler.
      disableBlinkFeatures: 'Auxclick',
      additionalArguments: [`${SECURE_PROTECTION_ARG}${input.secureProtection === 'os' ? 'os' : 'memory'}`],
    },
  };
}
