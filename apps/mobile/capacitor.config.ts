// Capacitor configuration for the SYNC LIFE iOS/Android shell.
// @capacitor/cli is not installed in the build environment, so the config is
// typed with a local subset of CapacitorConfig (src/capacitor-config-types.ts).
// Once installed, `import type { CapacitorConfig } from '@capacitor/cli'` can
// replace it without changing any values.
import type { MobileCapacitorConfig } from './src/capacitor-config-types';

const config: MobileCapacitorConfig = {
  // Placeholder: the owner picks the real reverse-DNS id (a domain they control)
  // before any signing or store work. com.example cannot be registered with Apple.
  appId: 'com.example.synclife',
  appName: 'SYNC LIFE',
  // The built UI plus the native OCR registration script (scripts/build-web.ts after
  // `npm run build` at the repository root), copied by `cap sync`. app.js is unchanged.
  webDir: 'dist/web',
  // Debug builds would otherwise log every plugin call with its arguments,
  // including secure-storage values (tokens). Never log.
  loggingBehavior: 'none',
  server: {
    androidScheme: 'https',
    cleartext: false,
    // No navigation outside the bundled app; no remote server URL (no live reload).
    allowNavigation: [],
  },
  android: {
    allowMixedContent: false,
    // webContentsDebuggingEnabled is left at Capacitor's default:
    // enabled for debug builds, disabled for release builds.
  },
  ios: {
    // The UI applies env(safe-area-inset-*) itself (viewport-fit=cover).
    contentInset: 'never',
  },
  plugins: {
    // Keep fetch/XHR and cookies inside the web view so the web security model
    // (and any future CSP connect-src) applies; no native HTTP or cookie patching.
    CapacitorHttp: { enabled: false },
    CapacitorCookies: { enabled: false },
    LocalNotifications: {
      // Android status-bar icon: add res/drawable/ic_stat_synclife after `cap add android`.
      smallIcon: 'ic_stat_synclife',
      iconColor: '#16D9CE',
    },
  },
};

export default config;
