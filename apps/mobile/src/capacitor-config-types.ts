// Local subset of @capacitor/cli's CapacitorConfig, limited to the fields
// capacitor.config.ts sets. Field names follow the Capacitor 8 documentation;
// checked against the real type by src/plugin-compat.check.ts once installed.

export interface MobileCapacitorConfig {
  appId: string;
  appName: string;
  webDir: string;
  loggingBehavior?: 'none' | 'debug' | 'production';
  server?: {
    androidScheme?: string;
    cleartext?: boolean;
    allowNavigation?: string[];
  };
  android?: {
    allowMixedContent?: boolean;
    webContentsDebuggingEnabled?: boolean;
  };
  ios?: {
    contentInset?: 'automatic' | 'scrollableAxes' | 'never' | 'always';
    webContentsDebuggingEnabled?: boolean;
  };
  plugins?: {
    CapacitorHttp?: { enabled?: boolean };
    CapacitorCookies?: { enabled?: boolean };
    LocalNotifications?: { smallIcon?: string; iconColor?: string };
  };
}
