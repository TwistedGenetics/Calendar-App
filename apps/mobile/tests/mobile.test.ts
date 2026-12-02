import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import config from '../capacitor.config';
import { createMobilePlatform, type MobileModules } from '../src/mobile-platform';
import { DATA_EXTRACTION_RULES_XML, patchAndroidManifest, patchInfoPlist, type NativePermissions } from '../src/native-config';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const loadPermissions = async () =>
  JSON.parse(await readFile(path.join(root, 'native/permissions.json'), 'utf8')) as NativePermissions & {
    inAppRationale: Record<string, string>;
  };

test('capacitor config points at the mobile web build and keeps the web view locked down', () => {
  assert.equal(path.resolve(root, config.webDir), path.resolve(root, 'dist/web'));
  assert.equal(config.loggingBehavior, 'none', 'plugin calls (including secure storage values) are never logged');
  assert.equal(config.server?.androidScheme, 'https');
  assert.equal(config.server?.cleartext, false);
  assert.deepEqual(config.server?.allowNavigation, []);
  assert.equal((config.server as Record<string, unknown>).url, undefined, 'no remote/live-reload server');
  assert.equal(config.android?.allowMixedContent, false);
  assert.notEqual(config.android?.webContentsDebuggingEnabled, true);
  assert.notEqual(config.ios?.webContentsDebuggingEnabled, true);
  assert.equal(config.plugins?.CapacitorHttp?.enabled, false);
  assert.equal(config.plugins?.CapacitorCookies?.enabled, false);
  assert.match(config.appId, /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*){2,}$/, 'valid reverse-DNS id');
  assert.equal(config.appId, 'com.example.synclife', 'placeholder until the owner chooses');
});

test('capacitor config webDir matches the mobile web build output, which copies the UI build output', async () => {
  const ui = await readFile(path.join(root, '../ui/scripts/build.mjs'), 'utf8');
  assert.match(ui, /outdir: path\.join\(root, 'dist'\)/);
  const web = await readFile(path.join(root, 'scripts/build-web.ts'), 'utf8');
  assert.match(web, /options\.uiDist \?\? path\.join\(MOBILE_ROOT, '\.\.\/ui\/dist'\)/);
  assert.match(web, /options\.outDir \?\? path\.join\(MOBILE_ROOT, 'dist\/web'\)/);
});

test('permission drafts are complete, plain English and least-privilege', async () => {
  const p = await loadPermissions();
  assert.deepEqual(Object.keys(p.ios.infoPlist).sort(), ['NSCameraUsageDescription', 'NSPhotoLibraryUsageDescription']);
  for (const text of [...Object.values(p.ios.infoPlist), ...Object.values(p.inAppRationale)]) {
    assert.ok(text.length >= 40 && text.length <= 200, text);
    assert.match(text, /^[A-Z]/);
    assert.match(text, /\.$/);
    assert.doesNotMatch(text, /TODO|lorem|\$\{|<|>/i);
  }
  assert.deepEqual(Object.keys(p.inAppRationale).sort(), ['camera', 'notifications', 'photos']);
  assert.deepEqual(p.android.usesPermissions, ['android.permission.POST_NOTIFICATIONS', 'android.permission.SCHEDULE_EXACT_ALARM']);
  for (const excessive of ['CAMERA', 'READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE', 'READ_MEDIA_IMAGES', 'ACCESS_FINE_LOCATION', 'USE_EXACT_ALARM']) {
    assert.ok(!p.android.usesPermissions.includes(`android.permission.${excessive}`), excessive);
  }
});

// Synthetic templates shaped like Capacitor's generated files.
const MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <application
        android:allowBackup="true"
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name"
        android:theme="@style/AppTheme">
        <activity android:name=".MainActivity" android:exported="true" />
    </application>

    <!-- Permissions -->
    <uses-permission android:name="android.permission.INTERNET" />
</manifest>
`;

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleDisplayName</key>
	<string>SYNC LIFE</string>
	<key>NSCameraUsageDescription</key>
	<string>old text</string>
</dict>
</plist>
`;

test('android manifest patch disables backup and adds permissions idempotently', async () => {
  const p = await loadPermissions();
  const once = patchAndroidManifest(MANIFEST, p.android.usesPermissions);
  assert.match(once, /android:allowBackup="false"/);
  assert.doesNotMatch(once, /android:allowBackup="true"/);
  assert.match(once, /android:fullBackupContent="false"/);
  assert.match(once, /android:dataExtractionRules="@xml\/data_extraction_rules"/);
  assert.match(once, /<uses-permission android:name="android.permission.POST_NOTIFICATIONS" \/>\n/);
  assert.ok(once.trimEnd().endsWith('</manifest>'));
  assert.equal(patchAndroidManifest(once, p.android.usesPermissions), once, 'idempotent');
  assert.equal((once.match(/android.permission.INTERNET/g) ?? []).length, 1);
  assert.throws(() => patchAndroidManifest('<html></html>', []));
  assert.throws(() => patchAndroidManifest(MANIFEST, ['android.permission.X" /><evil']));
  assert.match(DATA_EXTRACTION_RULES_XML, /<cloud-backup>[\s\S]*<exclude domain="root" \/>[\s\S]*<device-transfer>/);
});

test('Info.plist patch adds or replaces usage strings, escaped and idempotent', async () => {
  const p = await loadPermissions();
  const once = patchInfoPlist(PLIST, p.ios.infoPlist);
  assert.doesNotMatch(once, /old text/);
  assert.equal((once.match(/<key>NSCameraUsageDescription<\/key>/g) ?? []).length, 1);
  assert.match(once, /<key>NSPhotoLibraryUsageDescription<\/key>\n\t<string>SYNC LIFE lets you pick/);
  assert.ok(once.trimEnd().endsWith('</plist>'));
  assert.equal(patchInfoPlist(once, p.ios.infoPlist), once, 'idempotent');
  const escaped = patchInfoPlist(PLIST, { NSCameraUsageDescription: 'Rota photos <only> & nothing else, promise.' });
  assert.match(escaped, /Rota photos &lt;only&gt; &amp; nothing else, promise\./);
  assert.throws(() => patchInfoPlist(PLIST, { CFBundleIdentifier: 'x'.repeat(30) }));
  assert.throws(() => patchInfoPlist(PLIST, { NSCameraUsageDescription: 'short' }));
});

test('createMobilePlatform uses native plugins only inside the native shell', async () => {
  const keychain = new Map<string, unknown>();
  const modules: MobileModules = {
    Capacitor: { getPlatform: () => 'android', isNativePlatform: () => true },
    FilePicker: { pickFiles: async () => ({ files: [] }) },
    SecureStorage: {
      get: async (k) => keychain.get(k) ?? null,
      set: async (k, v) => void keychain.set(k, v),
      remove: async (k) => keychain.delete(k),
      clear: async () => keychain.clear(),
    },
    LocalNotifications: {
      schedule: async () => ({}),
      cancel: async () => {},
      checkPermissions: async () => ({ display: 'granted' }),
      requestPermissions: async () => ({ display: 'granted' }),
    },
  };
  const native = createMobilePlatform(modules);
  assert.equal(native.kind, 'android');
  assert.equal(native.capturePhoto, undefined, 'no camera module, no capturePhoto');
  await native.secureStorage.set('auth.session', 'synthetic-token');
  assert.equal(keychain.get('auth.session'), 'synthetic-token');

  const browser = createMobilePlatform({ ...modules, Capacitor: { getPlatform: () => 'web', isNativePlatform: () => false } });
  assert.equal(browser.kind, 'web');
  await browser.secureStorage.set('auth.session', 'synthetic-token-2');
  assert.equal(keychain.get('auth.session'), 'synthetic-token', 'web never writes through the plugin');
});

test('native projects are not generated or committed by this stream', () => {
  assert.equal(existsSync(path.join(root, 'ios')), false);
  assert.equal(existsSync(path.join(root, 'android')), false);
});

test('android versionCode patch: Groovy and Kotlin DSL, validated', async () => {
  const { patchAndroidVersionCode } = await import('../src/native-config');
  const groovy = 'android {\n    defaultConfig {\n        applicationId "com.example.synclife"\n        versionCode 1\n        versionName "1.0"\n    }\n}\n';
  assert.match(patchAndroidVersionCode(groovy, 42), /versionCode 42\n/);
  assert.equal(patchAndroidVersionCode(patchAndroidVersionCode(groovy, 42), 43), patchAndroidVersionCode(groovy, 43));
  assert.match(patchAndroidVersionCode('android { defaultConfig { versionCode = 1 } }', 7), /versionCode = 7/);
  for (const bad of [0, -1, 1.5, Number.NaN, 2_100_000_001]) assert.throws(() => patchAndroidVersionCode(groovy, bad), Error, String(bad));
  assert.throws(() => patchAndroidVersionCode('plugins {}', 2));
});
