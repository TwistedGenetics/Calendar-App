import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const WORKFLOWS = ['platform-build.yml', 'platform-ios.yml', 'platform-android.yml'] as const;
/** Workflow lines without comments. */
const code = async (file: string) =>
  (await readFile(path.join(repo, '.github/workflows', file), 'utf8'))
    .split('\n')
    .map((l) => l.replace(/\s+#.*$/, ''))
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

test('every platform workflow is manual-only with read-only permissions', async () => {
  for (const file of WORKFLOWS) {
    const w = await code(file);
    assert.match(w, /^on:\n {2}workflow_dispatch:\n/m, file);
    for (const trigger of ['push:', 'pull_request', 'schedule:', 'workflow_run', 'release:', 'repository_dispatch', 'workflow_call']) {
      assert.ok(!w.includes(trigger), `${file}: ${trigger}`);
    }
    assert.match(w, /^permissions:\n {2}contents: read\n/m, file);
    assert.doesNotMatch(w, /write-all|contents: write|packages: write|id-token: write|pages: write|deployments: write/, file);
  }
});

test('no workflow publishes, uploads to a store or hosts anything; artifacts expire after 7 days', async () => {
  for (const file of WORKFLOWS) {
    const w = await code(file);
    assert.doesNotMatch(w, /gh release|npm publish|altool|notarytool|fastlane|upload-to-app-store|-exportArchive|gradlew publish|bundleRelease|deploy-pages|wrangler|firebase/i, file);
    assert.equal(count(w, /persist-credentials: false/g), count(w, /actions\/checkout@/g), `${file}: checkout never keeps the token`);
    assert.equal(count(w, /retention-days: 7/g), count(w, /actions\/upload-artifact@/g), `${file}: short-lived artifacts`);
    assert.doesNotMatch(w, /GH_TOKEN|GITHUB_TOKEN|github\.token/, file);
  }
});

test('desktop/PWA workflow: no secrets, unsigned DMG after the checks, PWA verified in Chromium', async () => {
  const w = await code('platform-build.yml');
  assert.doesNotMatch(w, /secrets\.|CSC_LINK|APPLE_ID|APPLE_API_KEY|KEYSTORE/);
  assert.match(w, /--publish never/);
  assert.match(w, /CSC_IDENTITY_AUTO_DISCOVERY: 'false'/);
  assert.equal(count(w, /needs: checks/g), 1);
  assert.match(w, /apps\/web\/scripts\/verify-pwa\.ts/);
  assert.match(w, /verify-bundle\.mjs --browser/);
  assert.match(w, /codesign -dv "\$app" 2>&1 \| grep -E '\^Signature=adhoc\$'/, 'the DMG job proves the signature is ad-hoc');
  assert.doesNotMatch(w, /notarytool|--sign "Developer ID|CSC_LINK/);
});

test('iOS workflow: unsigned build only, no Apple account, team, profile or secret', async () => {
  const w = await code('platform-ios.yml');
  assert.doesNotMatch(w, /secrets\.|APPLE_|PROVISIONING|-allowProvisioningUpdates|DEVELOPMENT_TEAM=[A-Z0-9]|CODE_SIGN_IDENTITY="?[A-Za-z]/);
  assert.match(w, /CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO/);
  assert.match(w, /runs-on: macos-/);
  assert.match(w, /shell: bash/, 'pipefail so xcodebuild failures are not hidden');
  assert.match(w, /Xcode 26 or later/);
  assert.match(w, /zip -qry .*\.ipa"? Payload/);
});

test('Android workflow: owner keystore only through four named secrets, scoped to two steps, never printed or kept', async () => {
  const raw = await readFile(path.join(repo, '.github/workflows/platform-android.yml'), 'utf8');
  const w = await code('platform-android.yml');
  const names = [...w.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(names)].sort(), ['ANDROID_KEYSTORE_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD']);
  for (const line of w.split('\n').filter((l) => l.includes('secrets.'))) {
    assert.match(line, /^\s+[A-Z0-9_]+: \$\{\{ secrets\./, `secrets only as step env values: ${line.trim()}`);
  }
  const jobEnv = raw.slice(raw.indexOf('    env:'), raw.indexOf('    steps:'));
  assert.doesNotMatch(jobEnv, /secrets\./, 'no secret in the job-wide environment');
  assert.doesNotMatch(w, /echo[^\n]*\$(KS_PASS|KEY_PASS|KEYSTORE_BASE64)|--ks-pass pass:|--key-pass pass:|set -x/);
  assert.match(w, /--ks-pass env:KS_PASS --key-pass env:KEY_PASS/);
  assert.match(w, /trap 'rm -f "\$keystore"/);
  assert.match(w, /umask 077/);
  assert.match(w, /apksigner" verify/);
  assert.match(w, /assembleDebug/);
  assert.match(w, /assembleRelease/);
  assert.match(w, /SYNCLIFE_ANDROID_VERSION_CODE: \$\{\{ github\.run_number \}\}/);
});

test('iOS and Android workflows build the mobile web folder (native OCR registration) before cap sync', async () => {
  for (const file of ['platform-ios.yml', 'platform-android.yml']) {
    const w = await code(file);
    const ui = w.indexOf('npm run build');
    const web = w.indexOf('apps/mobile/scripts/build-web.ts');
    const sync = w.indexOf('cap sync');
    assert.ok(ui > 0 && web > ui && sync > web, file);
  }
});
