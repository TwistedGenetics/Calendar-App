// Applies native/permissions.json to the generated native projects.
// Run after `npx cap add ios|android` (and after each `cap sync` that regenerates them):
//   node --import tsx apps/mobile/scripts/apply-native-config.ts
// Platforms whose project folder does not exist are skipped.
// SYNCLIFE_ANDROID_VERSION_CODE (CI: the run number) sets the Android versionCode.
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_EXTRACTION_RULES_XML, patchAndroidManifest, patchAndroidVersionCode, patchInfoPlist, type NativePermissions } from '../src/native-config';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const permissions = JSON.parse(await readFile(path.join(root, 'native/permissions.json'), 'utf8')) as NativePermissions;

const manifest = path.join(root, 'android/app/src/main/AndroidManifest.xml');
if (existsSync(manifest)) {
  await writeFile(manifest, patchAndroidManifest(await readFile(manifest, 'utf8'), permissions.android.usesPermissions));
  const xmlDir = path.join(root, 'android/app/src/main/res/xml');
  await mkdir(xmlDir, { recursive: true });
  await writeFile(path.join(xmlDir, 'data_extraction_rules.xml'), DATA_EXTRACTION_RULES_XML);
  console.log('android: manifest patched (backup off, permissions), data_extraction_rules.xml written');
  const versionCode = process.env.SYNCLIFE_ANDROID_VERSION_CODE;
  if (versionCode) {
    const gradle = path.join(root, 'android/app/build.gradle');
    await writeFile(gradle, patchAndroidVersionCode(await readFile(gradle, 'utf8'), Number(versionCode)));
    console.log(`android: versionCode ${Number(versionCode)}`);
  }
} else {
  console.log('android: project not found, skipped (run `npx cap add android` first)');
}

const plist = path.join(root, 'ios/App/App/Info.plist');
if (existsSync(plist)) {
  await writeFile(plist, patchInfoPlist(await readFile(plist, 'utf8'), permissions.ios.infoPlist));
  console.log('ios: Info.plist usage descriptions set');
} else {
  console.log('ios: project not found, skipped (run `npx cap add ios` first)');
}
