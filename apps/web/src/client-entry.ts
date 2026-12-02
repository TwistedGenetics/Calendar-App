// Entry for dist/pwa.js, loaded (deferred, before app.js) only by the PWA build.
// Electron and Capacitor load apps/ui/dist directly and never include it.
import { browserPwaEnvironment, createPwaController, installPwaGlobal } from './client';
import { syncThemeColor, type ThemeColors } from './theme-color';

declare const __PWA_THEME_COLORS__: ThemeColors;

const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;

const controller = createPwaController(browserPwaEnvironment(window));
installPwaGlobal(window, controller.api);
syncThemeColor(document, __PWA_THEME_COLORS__);

// Register after load so the first paint never competes with precaching.
if (document.readyState === 'complete') void controller.start();
else window.addEventListener('load', () => void controller.start(), { once: true });

// Look for a new version when the app returns to the foreground (at most every 30 minutes).
let lastCheck = Date.now();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || Date.now() - lastCheck < UPDATE_CHECK_INTERVAL_MS) return;
  lastCheck = Date.now();
  void controller.api.checkForUpdate();
});
