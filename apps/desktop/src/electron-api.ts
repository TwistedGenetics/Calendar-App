// Narrow, locally declared views of the Electron APIs this shell uses.
// Electron is not installed in the build environment, so main.ts and preload.ts
// load it with require('electron') and type it with these interfaces.
// After `npm install`, run `tsc -p apps/desktop/tsconfig.electron-check.json`
// to check these shapes against the real Electron typings (electron-compat.check.ts).

export interface ElectronEventLike {
  preventDefault(): void;
}

export interface NavigationEventLike extends ElectronEventLike {
  /** Present on Electron >= 25 navigation events. */
  url?: string;
}

export interface WebFrameLike {
  url: string;
  parent: WebFrameLike | null;
}

export interface IpcMainInvokeEventLike {
  sender: { id: number };
  senderFrame: WebFrameLike | null;
}

export interface IpcMainLike {
  handle(channel: string, listener: (event: IpcMainInvokeEventLike, ...args: unknown[]) => Promise<unknown>): void;
}

export interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
}

export interface ContextBridgeLike {
  exposeInMainWorld(apiKey: string, api: unknown): void;
}

export interface WebPreferencesLike {
  preload: string;
  contextIsolation: boolean;
  nodeIntegration: boolean;
  nodeIntegrationInWorker: boolean;
  nodeIntegrationInSubFrames: boolean;
  sandbox: boolean;
  webSecurity: boolean;
  allowRunningInsecureContent: boolean;
  webviewTag: boolean;
  experimentalFeatures: boolean;
  navigateOnDragDrop: boolean;
  safeDialogs: boolean;
  devTools: boolean;
  spellcheck: boolean;
  autoplayPolicy: 'document-user-activation-required';
  disableBlinkFeatures: string;
  /** Appended to process.argv of the renderer; the sandboxed preload reads only SECURE_PROTECTION_ARG. */
  additionalArguments: string[];
}

export interface BrowserWindowOptionsLike {
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  show: boolean;
  title: string;
  backgroundColor: string;
  titleBarStyle: 'hiddenInset';
  trafficLightPosition: { x: number; y: number };
  webPreferences: WebPreferencesLike;
}

export interface WindowOpenDetailsLike {
  url: string;
}

export interface WebContentsLike {
  id: number;
  on(event: 'will-navigate' | 'will-redirect', listener: (event: NavigationEventLike, url: string) => void): unknown;
  on(event: 'will-attach-webview', listener: (event: ElectronEventLike) => void): unknown;
  setWindowOpenHandler(handler: (details: WindowOpenDetailsLike) => { action: 'deny' }): void;
}

export interface BrowserWindowLike {
  webContents: WebContentsLike;
  loadURL(url: string): Promise<void>;
  once(event: 'ready-to-show', listener: () => void): unknown;
  on(event: 'closed', listener: () => void): unknown;
  show(): void;
  focus(): void;
  isMinimized(): boolean;
  restore(): void;
}

/** W is the window type the constructor makes; dialogs take that same type as their parent. */
export interface BrowserWindowConstructorLike<W extends BrowserWindowLike = BrowserWindowLike> {
  new (options: BrowserWindowOptionsLike): W;
  getAllWindows(): W[];
}

export interface PermissionRequestDetailsLike {
  requestingUrl?: string;
}

export interface OnBeforeRequestDetailsLike {
  url: string;
}

export interface SessionLike {
  setPermissionRequestHandler(
    handler: (
      webContents: unknown,
      permission: string,
      callback: (granted: boolean) => void,
      details: PermissionRequestDetailsLike,
    ) => void,
  ): void;
  setPermissionCheckHandler(handler: (webContents: unknown, permission: string, requestingOrigin: string) => boolean): void;
  setDevicePermissionHandler(handler: () => boolean): void;
  webRequest: {
    onBeforeRequest(
      filter: { urls: string[] },
      listener: (details: OnBeforeRequestDetailsLike, callback: (response: { cancel: boolean }) => void) => void,
    ): void;
  };
}

export interface ProtocolLike {
  registerSchemesAsPrivileged(
    schemes: { scheme: string; privileges: { standard: boolean; secure: boolean; supportFetchAPI: boolean; corsEnabled: boolean; stream: boolean } }[],
  ): void;
  handle(scheme: string, handler: (request: Request) => Promise<Response>): void;
}

export interface OpenDialogOptionsLike {
  title: string;
  buttonLabel: string;
  properties: 'openFile'[];
  filters: { name: string; extensions: string[] }[];
}

export interface DialogLike<W extends BrowserWindowLike = BrowserWindowLike> {
  showOpenDialog(window: W, options: OpenDialogOptionsLike): Promise<{ canceled: boolean; filePaths: string[] }>;
}

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface NativeNotificationLike {
  show(): void;
  on(event: 'click' | 'close', listener: () => void): unknown;
}

export interface NotificationConstructorLike {
  new (options: { title: string; body: string; silent: boolean }): NativeNotificationLike;
  isSupported(): boolean;
}

export interface AppLike {
  readonly isPackaged: boolean;
  getPath(name: 'userData'): string;
  whenReady(): Promise<void>;
  on(event: 'activate' | 'second-instance' | 'window-all-closed', listener: () => void): unknown;
  on(event: 'web-contents-created', listener: (event: unknown, contents: WebContentsLike) => void): unknown;
  quit(): void;
  requestSingleInstanceLock(): boolean;
  enableSandbox(): void;
}

export interface ElectronMainModule<W extends BrowserWindowLike = BrowserWindowLike> {
  app: AppLike;
  BrowserWindow: BrowserWindowConstructorLike<W>;
  protocol: ProtocolLike;
  session: { defaultSession: SessionLike };
  ipcMain: IpcMainLike;
  dialog: DialogLike<W>;
  safeStorage: SafeStorageLike;
  shell: { openExternal(url: string): Promise<void> };
  Notification: NotificationConstructorLike;
  nativeTheme: { shouldUseDarkColors: boolean };
}

export interface ElectronPreloadModule {
  contextBridge: ContextBridgeLike;
  ipcRenderer: IpcRendererLike;
}
