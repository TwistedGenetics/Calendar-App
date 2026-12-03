import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Build-candidate workflow (ISS-063). Owner instruction: no installer leaves the runner
// without the owner's manual request; nothing is ever published.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const FILE = 'platform-candidates.yml';
const raw = () => readFile(path.join(repo, '.github/workflows', FILE), 'utf8');
/** Workflow lines without comments. */
const code = async () =>
  (await raw())
    .split('\n')
    .map((l) => l.replace(/\s+#.*$/, ''))
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

/** Splits a job's steps into blocks ("      - ..." up to the next step). */
function steps(w: string): string[] {
  const out: string[] = [];
  let current: string[] | null = null;
  for (const line of w.split('\n')) {
    if (/^ {6}- /.test(line)) {
      if (current) out.push(current.join('\n'));
      current = [line];
    } else if (current && (/^ {7,}\S/.test(line) || line.trim() === '')) {
      current.push(line);
    } else if (current) {
      out.push(current.join('\n'));
      current = null;
    }
  }
  if (current) out.push(current.join('\n'));
  return out;
}

/** The job block "  <name>:" up to the next job. */
function job(w: string, name: string): string {
  const start = w.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `job ${name}`);
  const rest = w.slice(start + 1);
  const next = rest.slice(3).search(/\n {2}[a-z0-9-]+:\n/);
  return next < 0 ? rest : rest.slice(0, next + 3);
}

test('one platform workflow: the candidate workflow replaces the three manual ones', async () => {
  const files = (await readdir(path.join(repo, '.github/workflows'))).filter((f) => f.startsWith('platform-'));
  assert.deepEqual(files, [FILE]);
});

test('triggers: push to candidate/** or beta/**, and manual runs, only; read-only permissions everywhere', async () => {
  const w = await code();
  assert.match(w, /^on:\n {2}push:\n {4}branches: \['candidate\/\*\*', 'beta\/\*\*'\]\n {2}workflow_dispatch:\n/m);
  for (const trigger of ['pull_request', 'schedule:', 'workflow_run', 'release:', 'repository_dispatch', 'workflow_call', 'tags:']) {
    assert.ok(!w.includes(trigger), trigger);
  }
  assert.match(w, /^permissions:\n {2}contents: read\n/m);
  assert.equal(count(w, /permissions:/g), 1, 'no job widens the permissions');
  assert.doesNotMatch(w, /write-all|: write\b/);
  assert.doesNotMatch(w, /GH_TOKEN|GITHUB_TOKEN|github\.token/);
});

test('every action is pinned to a full commit SHA; checkout never keeps the token', async () => {
  const w = await code();
  const uses = [...w.matchAll(/^\s+(?:- )?uses: (\S+)/gm)].map((m) => m[1] ?? '');
  assert.ok(uses.length > 10);
  for (const u of uses) {
    if (u.startsWith('./.github/actions/')) continue;
    assert.match(u, /^actions\/[a-z-]+@[0-9a-f]{40}$/, u);
  }
  const r = await raw();
  for (const line of r.split('\n').filter((l) => /uses: actions\//.test(l))) {
    assert.match(line, /@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, `version noted: ${line.trim()}`);
  }
  assert.equal(count(w, /persist-credentials: false/g), count(w, /actions\/checkout@/g));
});

test('three modes exactly: candidate/** verifies only; the owner\'s manual run uploads for 3 days; beta/** uploads for 14 days', async () => {
  const w = await code();
  // Mode 2: manual run by the repository owner who ticked upload_installers.
  const gate = /^ {2}UPLOAD_INSTALLERS: \$\{\{ (.+) \}\}$/m.exec(w)?.[1] ?? '';
  assert.deepEqual(gate.split(' && '), ["github.event_name == 'workflow_dispatch'", 'inputs.upload_installers', 'github.actor == github.repository_owner', 'github.triggering_actor == github.repository_owner']);
  // Mode 3: a push (never a manual run) to a beta/** branch.
  const beta = /^ {2}BETA: \$\{\{ (.+) \}\}$/m.exec(w)?.[1] ?? '';
  assert.equal(beta, "github.event_name == 'push' && startsWith(github.ref, 'refs/heads/beta/')");
  // Mode 1 (candidate/**) is every other push: neither flag can be true for it.
  assert.equal(count(w, /UPLOAD_INSTALLERS:|BETA:/g), 2, 'no job redefines the flags');
  assert.doesNotMatch(w, /candidate\/[^*']/, 'no special case for a candidate branch');

  const uploads = steps(w).filter((s) => s.includes('actions/upload-artifact@'));
  const installers = uploads.filter((s) => /name: installer-/.test(s));
  assert.deepEqual(installers.map((s) => /name: (installer-[a-z]+)/.exec(s)?.[1]).sort(), ['installer-android', 'installer-ios', 'installer-macos', 'installer-pwa']);
  for (const s of installers) {
    // No status function: the implicit success() means every check of that platform passed first.
    assert.match(s, /if: \$\{\{ env\.UPLOAD_INSTALLERS == 'true' \|\| env\.BETA == 'true' \}\}$/m);
    assert.match(s, /retention-days: \$\{\{ env\.BETA == 'true' && 14 \|\| 3 \}\}$/m);
    assert.match(s, /if-no-files-found: error/);
  }
  const combined = uploads.filter((s) => s.includes('steps.beta.outputs.name'));
  assert.equal(combined.length, 1);
  assert.match(combined[0] ?? '', /if: \$\{\{ env\.BETA == 'true' \}\}$/m);
  assert.match(combined[0] ?? '', /path: beta-package\/\n/);
  assert.match(combined[0] ?? '', /retention-days: 14$/m);
  for (const s of uploads.filter((u) => !installers.includes(u) && !combined.includes(u))) {
    assert.doesNotMatch(s, /\.(dmg|ipa|apk|zip)\b|SyncLife-|SYNC-LIFE-|apps\/web\/dist|release\/|beta-/, 'manifest, parts and logs only');
    assert.match(s, /retention-days: (14|30)$/m);
  }
  // Every step that touches downloaded installers is beta-only.
  for (const s of steps(job(w, 'manifest')).filter((st) => /installer-\*|beta-package|beta-installers/.test(st))) {
    assert.match(s, /if: \$\{\{ env\.BETA == 'true' \}\}$/m);
  }
  assert.match(job(w, 'manifest'), /candidate-manifest\.mjs package --manifest candidate-manifest\.json --installers beta-installers --out beta-package/);
  // Beta is demo-only and is told to the settings check, which refuses a server origin.
  assert.match(job(w, 'checks'), /settings --upload "\$UPLOAD_INSTALLERS" --beta "\$BETA" --diagnostics "\$DIAGNOSTICS"/);
});

test('nothing is published, notarised, sent to a store or hosted', async () => {
  const w = await code();
  assert.doesNotMatch(w, /softprops|create-release|upload-release|git tag|git push|actions\/deploy|upload-pages/i);
  assert.doesNotMatch(w, /gh release|npm publish|altool|notarytool|fastlane|upload-to-app-store|-exportArchive|gradlew publish|bundleRelease|deploy-pages|wrangler|firebase|--publish always|--publish onTag/i);
  assert.match(w, /--publish never/);
});

test('every build job runs after the checks; the manifest job merges all four parts', async () => {
  const w = await code();
  for (const name of ['pwa', 'macos-dmg', 'ios-ipa', 'android-apk']) {
    const j = job(w, name);
    assert.match(j, /\n {4}needs: checks\n/, name);
    assert.match(j, /candidate-manifest\.mjs part --platform (pwa|macos|ios|android) --ocr '[^']*on by default[^']*' --file /, `${name} states its on-device OCR`);
    assert.match(j, /\. packages\/platform\/tooling\/candidate-check\.sh/, name);
  }
  const m = job(w, 'manifest');
  assert.match(m, /needs: \[checks, pwa, macos-dmg, ios-ipa, android-apk\]/);
  assert.match(m, /candidate-manifest\.mjs merge /);
  assert.match(m, /--jobs "\$JOB_RESULTS"/);
  const c = job(w, 'checks');
  for (const verifier of ['npm run typecheck', 'tsconfig.electron-check.json', 'tsconfig.plugins-check.json', 'npm run test:pwa', 'verify-bundle.mjs --browser', 'apps/mobile/scripts/verify-mobile.ts', 'baseline-renderer']) {
    assert.ok(c.includes(verifier), verifier);
  }
});

test('macOS: ad-hoc signature only, verified; no certificate, account or secret', async () => {
  const j = job(await code(), 'macos-dmg');
  assert.doesNotMatch(j, /secrets\.|CSC_LINK|APPLE_ID|APPLE_API_KEY|KEYSTORE/);
  assert.match(j, /CSC_IDENTITY_AUTO_DISCOVERY: 'false'/);
  assert.match(j, /runs-on: macos-/);
  assert.match(j, /codesign --verify --deep --strict/);
  assert.match(j, /\^Signature=adhoc\$/);
  assert.match(j, /\^TeamIdentifier=not set\$/);
  assert.match(j, /lipo -archs/);
  assert.match(j, /hdiutil verify/);
  assert.match(j, /electron-fuses read/);
  assert.match(j, /Contents\/Resources\/LICENSE\.electron\.txt' && test -s '\$app\/Contents\/Resources\/LICENSES\.chromium\.html'/, 'Electron and Chromium licence texts are in the app');
});

test('iOS: unsigned build only, no Apple account, team, profile or secret; web folder built before cap sync', async () => {
  const j = job(await code(), 'ios-ipa');
  assert.doesNotMatch(j, /secrets\.|APPLE_|PROVISIONING|-allowProvisioningUpdates|DEVELOPMENT_TEAM=[A-Z0-9]|CODE_SIGN_IDENTITY="?[A-Za-z]/);
  assert.match(j, /CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO/);
  assert.match(j, /shell: bash/, 'pipefail so failures are not hidden by tee');
  assert.match(j, /Xcode 26 or later/);
  assert.match(j, /zip -qry .*\.ipa"? Payload/);
  assert.match(j, /unexpected signature/);
  const ui = j.indexOf('npm run build');
  const web = j.indexOf('apps/mobile/scripts/build-web.ts');
  const sync = j.indexOf('cap sync');
  assert.ok(ui > 0 && web > ui && sync > web);
});

test('Android: owner keystore only through four named secrets, in two steps, never printed or kept', async () => {
  const w = await code();
  const j = job(w, 'android-apk');
  const names = [...w.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(names)].sort(), ['ANDROID_KEYSTORE_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD']);
  for (const line of w.split('\n').filter((l) => l.includes('secrets.'))) {
    assert.match(line, /^ {10}[A-Z0-9_]+: \$\{\{ secrets\./, `secrets only as step env values: ${line.trim()}`);
  }
  const withSecrets = steps(j).filter((s) => s.includes('secrets.'));
  assert.equal(withSecrets.length, 2);
  const decodes = steps(j).filter((s) => s.includes('base64 --decode'));
  assert.equal(decodes.length, 1);
  assert.match(decodes[0] ?? '', /name: Sign the release APK with the owner's keystore/);
  assert.doesNotMatch(w, /echo[^\n]*\$(KS_PASS|KEY_PASS|KEYSTORE_BASE64|KEY_ALIAS)|--ks-pass pass:|--key-pass pass:|set -x/);
  assert.match(j, /--ks-pass env:KS_PASS --key-pass env:KEY_PASS/);
  assert.match(j, /trap 'rm -f "\$keystore"/);
  assert.match(j, /umask 077/);
  assert.match(j, /apksigner' verify --verbose/);
  assert.match(j, /assembleDebug/);
  assert.match(j, /assembleRelease/);
  assert.match(j, /SYNCLIFE_ANDROID_VERSION_CODE: \$\{\{ github\.run_number \}\}/);
  const ui = j.indexOf('npm run build');
  const web = j.indexOf('apps/mobile/scripts/build-web.ts');
  const sync = j.indexOf('cap sync');
  assert.ok(ui > 0 && web > ui && sync > web);
});

test('household server: checked before anything is built, then the same normalised origin reaches every shell', async () => {
  const w = await code();
  // The repository variable is read once, by the settings step of the checks job.
  assert.equal(count(w, /vars\.SYNCLIFE_SERVER_ORIGIN/g), 1);
  assert.match(w, /^ {2}SERVER_ORIGIN_SETTING: \$\{\{ vars\.SYNCLIFE_SERVER_ORIGIN \}\}$/m);
  const c = job(w, 'checks');
  const settings = c.indexOf('candidate-manifest.mjs settings');
  assert.ok(settings > 0 && settings < c.indexOf('npm ci'), 'settings are checked before npm ci');
  assert.match(c, /--upload "\$UPLOAD_INSTALLERS" --beta "\$BETA" --diagnostics "\$DIAGNOSTICS"/);
  assert.match(c, /--output "\$GITHUB_OUTPUT"/);
  assert.match(c, /server_origin: \$\{\{ steps\.settings\.outputs\.server_origin \}\}/);
  for (const name of ['pwa', 'macos-dmg', 'ios-ipa', 'android-apk', 'manifest']) {
    assert.match(job(w, name), /\n {6}SERVER_ORIGIN: \$\{\{ needs\.checks\.outputs\.server_origin \}\}\n/, name);
  }
  for (const [name, build] of [['pwa', 'apps/web/scripts/build.ts'], ['macos-dmg', 'apps/desktop/scripts/build.mjs'], ['ios-ipa', 'apps/mobile/scripts/build-web.ts'], ['android-apk', 'apps/mobile/scripts/build-web.ts']] as const) {
    const j = job(w, name);
    assert.match(j, new RegExp(`${build.replace(/[./]/g, '\\$&')} \\$\\{SERVER_ORIGIN:\\+--connect-src "\\$SERVER_ORIGIN"\\}`), `${name} builds with the server`);
    assert.match(j, /check "household server: \$\{SERVER_ORIGIN:-none \(demo only\)\}"/, `${name} checks the built connect-src`);
  }
  assert.match(job(w, 'manifest'), /--server "\$SERVER_ORIGIN"/);
});

test('the Electron and Capacitor plugin type checks are required: no step may fail quietly', async () => {
  const w = await code();
  assert.equal(count(w, /continue-on-error/g), 0);
  const typecheck = steps(job(w, 'checks')).find((st) => st.includes('npm run typecheck')) ?? '';
  assert.match(typecheck, /npm run typecheck && node_modules\/\.bin\/tsc --noEmit -p apps\/desktop\/tsconfig\.electron-check\.json && node_modules\/\.bin\/tsc --noEmit -p apps\/mobile\/tsconfig\.plugins-check\.json/);
  assert.doesNotMatch(w, /--advisory/);
});

test('security validation: npm audit of production dependencies gates the run on high or critical findings', async () => {
  const c = job(await code(), 'checks');
  const audit = steps(c).find((st) => st.includes('npm audit')) ?? '';
  assert.match(audit, /npm audit --omit=dev --audit-level=high 2>&1 \| tee logs\/npm-audit-production\.txt$/m, 'the gating command is the last one and is not softened');
  assert.equal(count(audit, /\|\| true/g), 2, 'only the two JSON reports may not fail the step');
  assert.ok(c.indexOf('npm audit') > c.indexOf('npm ci'));
  assert.equal(count(await code(), /\|\| true/g), 2);
});
