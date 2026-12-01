// Sandboxed preload (bundled to dist/preload.cjs). Exposes only the validated
// bridge; no Node APIs, no ipcRenderer, no generic invoke.
import { ELECTRON_BRIDGE_GLOBAL } from '@synclife/platform';
import type { ElectronPreloadModule } from './electron-api';
import { createPreloadBridge } from './preload-bridge';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const electron = require('electron') as ElectronPreloadModule;

electron.contextBridge.exposeInMainWorld(ELECTRON_BRIDGE_GLOBAL, createPreloadBridge(electron.ipcRenderer));
