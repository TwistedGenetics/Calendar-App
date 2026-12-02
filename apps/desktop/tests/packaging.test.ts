import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = async (file: string) => JSON.parse(await readFile(path.join(root, file), 'utf8')) as Record<string, any>;
/** Source with comment lines removed, so prose such as "never file://" does not trip the checks. */
const source = async (file: string) =>
  (await readFile(path.join(root, 'src', file), 'utf8'))
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join('\n');

test('electron-builder config: ad-hoc signed arm64 .app in an unsigned DMG, no Apple account, never published', async () => {
  const c = await readJson('electron-builder.json');
  assert.equal(c.publish, null);
  assert.deepEqual(c.mac.target, [{ target: 'dmg', arch: ['arm64'] }]);
  // Apple Silicon runs only signed arm64 code; an ad-hoc signature ("-") needs no certificate or
  // membership and gives the whole bundle a consistent seal (electron-builder 26 never ad-hoc signs
  // unless asked; null would leave the repackaged bundle with a broken signature: "damaged").
  assert.equal(c.mac.identity, '-', 'ad-hoc signature, no Developer ID');
  assert.equal(c.mac.notarize, false);
  assert.equal(c.mac.hardenedRuntime, false, 'electron-builder 26: ad-hoc signing needs hardenedRuntime off (or disable-library-validation)');
  assert.equal(c.dmg.sign, false);
  assert.equal(c.asar, true);
  assert.equal(c.appId, 'com.example.synclife', 'placeholder until the owner chooses an id');
  assert.ok(c.files.includes('!**/*.map'));
  assert.equal(c.win, undefined);
  assert.equal(c.linux, undefined);
});

test('the packaged app is named SYNC LIFE (data folder, Keychain item and prompts), not the npm name', async () => {
  // Electron names userData and the safeStorage Keychain item ("<name> Safe Storage") after
  // package.json productName, else name ("@synclife/desktop"); extraMetadata writes it into the
  // packaged package.json without touching the workspace manifest.
  const c = await readJson('electron-builder.json');
  assert.equal(c.productName, 'SYNC LIFE');
  assert.equal(c.extraMetadata?.productName, 'SYNC LIFE');
  assert.equal((await readJson('package.json')).productName, undefined);
});

test('electron-builder config flips hardening fuses', async () => {
  const f = (await readJson('electron-builder.json')).electronFuses;
  assert.equal(f.runAsNode, false);
  assert.equal(f.enableNodeOptionsEnvironmentVariable, false);
  assert.equal(f.enableNodeCliInspectArguments, false);
  assert.equal(f.enableEmbeddedAsarIntegrityValidation, true);
  assert.equal(f.onlyLoadAppFromAsar, true);
  assert.equal(f.enableCookieEncryption, true);
  assert.equal(f.grantFileProtocolExtraPrivileges, false);
  assert.equal(f.resetAdHocDarwinSignature, true, 'arm64 binaries need a valid ad-hoc signature after fuse flips');
});

test('package scripts never publish and pin exact tool versions', async () => {
  const p = await readJson('package.json');
  assert.equal(p.main, 'dist/main.cjs');
  assert.match(p.scripts['dist:mac'], /--publish never/);
  assert.equal(p.dependencies, undefined, 'everything is bundled; no runtime node_modules in the app');
  for (const [name, version] of Object.entries(p.devDependencies as Record<string, string>)) {
    assert.match(version, /^\d+\.\d+\.\d+$/, `${name} pinned exactly`);
  }
});

test('main process uses the hardened building blocks', async () => {
  const main = await source('main.ts');
  for (const needle of [
    'registerSchemesAsPrivileged',
    'app.enableSandbox()',
    'requestSingleInstanceLock',
    'setPermissionRequestHandler',
    'setPermissionCheckHandler',
    'setDevicePermissionHandler(() => false)',
    'onBeforeRequest',
    'setWindowOpenHandler',
    "'will-navigate'",
    "'will-redirect'",
    "'will-attach-webview'",
    'protocol.handle(APP_SCHEME',
    'isTrustedIpcSender',
    'createMainWindowOptions',
  ]) {
    assert.ok(main.includes(needle), needle);
  }
  assert.doesNotMatch(main, /file:\/\/|loadFile\(|nodeIntegration:\s*true|contextIsolation:\s*false|sandbox:\s*false|@electron\/remote|console\./);
});

test('preload exposes only the validated bridge', async () => {
  const preload = await source('preload.ts');
  assert.match(preload, /exposeInMainWorld\(ELECTRON_BRIDGE_GLOBAL, createPreloadBridge\(electron\.ipcRenderer, parseSecureProtectionArg\(process\.argv\)\)\)/);
  assert.equal((preload.match(/exposeInMainWorld/g) ?? []).length, 1);
  const bridge = await source('preload-bridge.ts');
  assert.doesNotMatch(bridge, /ipc\.(send|on|sendSync)\(|ipcRenderer\b(?!Like)/);
  assert.doesNotMatch(bridge + preload, /node:|from 'fs'|from 'path'/);
  // The only process access: reading main's protection flag from argv.
  assert.deepEqual([...(bridge + preload).matchAll(/process\.[a-zA-Z]+/g)].map((m) => m[0]), ['process.argv']);
});

test('desktop build has no style-hash workaround left (platform-002 landed)', async () => {
  const main = await readFile(path.join(root, 'src/main.ts'), 'utf8');
  const build = await readFile(path.join(root, 'scripts/build.mjs'), 'utf8');
  assert.doesNotMatch(main, /STYLE_HASHES|styleHashes/);
  assert.doesNotMatch(build, /computeUiStyleHashes|STYLE_HASHES/);
  assert.match(build, /const html = await readFile\(path\.join\(uiDist, 'index\.html'\), 'utf8'\);\n\s+assertNoInlineCode\(html\);/, 'build refuses inline code in the UI entry page');
});

test('on-device OCR (ADR-014): one build-time switch drives the CSP, the protocol and the assets; strict variant available', async () => {
  const main = await source('main.ts');
  assert.match(main, /const OCR_ENABLED = __SYNCLIFE_DESKTOP_OCR__ === true;/);
  assert.match(main, /buildContentSecurityPolicy\(\{ connectSrc: CONNECT_ORIGINS, ocr: OCR_ENABLED \}\)/);
  assert.match(main, /const CONNECT_ORIGINS: string\[\] = connectOriginsFromBuild\(/, 'the server origin comes only from the build, validated');
  assert.match(main, /createAppProtocolHandler\(\{ rootDir: UI_ROOT, csp: CSP, ocrAssets: OCR_ENABLED,/);
  assert.doesNotMatch(main, /unsafe-eval/);
  const build = await readFile(path.join(root, 'scripts/build.mjs'), 'utf8');
  assert.match(build, /ocr: !process\.argv\.includes\('--no-ocr'\)/, 'OCR on by default, --no-ocr for the strict build');
  assert.match(build, /__SYNCLIFE_DESKTOP_OCR__: JSON\.stringify\(ocr\)/);
  assert.match(build, /plugins: \[sideEffectFreeWorkspacePackages\(\)\]/, 'main and preload do not carry the OCR engine');
  assert.match(build, /insertOcrMeta\(html, bundle\)/);
});
