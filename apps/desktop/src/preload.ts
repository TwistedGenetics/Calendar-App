// Sandboxed preload (bundled to dist/preload.cjs). Exposes only the validated
// bridge; no Node APIs, no ipcRenderer, no generic invoke. The one value it reads
// from its environment is the secure-storage protection main put in argv.
import { ELECTRON_BRIDGE_GLOBAL } from '@synclife/platform';
import type { ElectronPreloadModule } from './electron-api';
import { createPreloadBridge } from './preload-bridge';
import { parseSecureProtectionArg } from './security/window-options';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const electron = require('electron') as ElectronPreloadModule;
declare const process: { argv: readonly unknown[] };

electron.contextBridge.exposeInMainWorld(ELECTRON_BRIDGE_GLOBAL, createPreloadBridge(electron.ipcRenderer, parseSecureProtectionArg(process.argv)));
