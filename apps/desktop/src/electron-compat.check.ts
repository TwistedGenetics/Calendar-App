// Type-level check of the narrow interfaces in electron-api.ts against the real
// Electron typings. Excluded from the normal typecheck because Electron is not
// installed yet. After `npm install`, run from the repository root:
//   node_modules/.bin/tsc --noEmit -p apps/desktop/tsconfig.electron-check.json
// Any error here means electron-api.ts drifted from the installed Electron.
import type * as Electron from 'electron';
import type { BrowserWindowOptionsLike, ElectronMainModule, ElectronPreloadModule } from './electron-api';

type MainModule = Pick<
  typeof Electron,
  'app' | 'BrowserWindow' | 'protocol' | 'session' | 'ipcMain' | 'dialog' | 'safeStorage' | 'shell' | 'Notification' | 'nativeTheme'
>;

// The real modules must satisfy the narrow views main.ts and preload.ts rely on.
// The window type is Electron's own: dialogs take the windows that BrowserWindow makes.
export const mainCompat = (m: MainModule): ElectronMainModule<Electron.BrowserWindow> => m;
export const preloadCompat = (m: Pick<typeof Electron, 'contextBridge' | 'ipcRenderer'>): ElectronPreloadModule => m;

// The hardened options must be valid real BrowserWindow options.
export const windowOptionsCompat = (o: BrowserWindowOptionsLike): Electron.BrowserWindowConstructorOptions => o;
