import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const workflow = () => readFile(path.join(repo, '.github/workflows/platform-build.yml'), 'utf8');
/** Workflow lines without comments. */
const code = async () =>
  (await workflow())
    .split('\n')
    .map((l) => l.replace(/\s+#.*$/, ''))
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');

test('platform workflow is manual-only with read-only permissions', async () => {
  const w = await code();
  assert.match(w, /^on:\n {2}workflow_dispatch:\n/m);
  for (const trigger of ['push:', 'pull_request', 'schedule:', 'workflow_run', 'release:', 'repository_dispatch']) {
    assert.ok(!w.includes(trigger), trigger);
  }
  assert.match(w, /^permissions:\n {2}contents: read\n/m);
  assert.doesNotMatch(w, /write-all|contents: write|packages: write|id-token: write/);
});

test('platform workflow uses no secrets and never publishes or signs', async () => {
  const w = await code();
  assert.doesNotMatch(w, /secrets\.|GH_TOKEN|GITHUB_TOKEN|CSC_LINK|APPLE_ID|APPLE_API_KEY|KEYSTORE|gh release|npm publish/);
  assert.match(w, /--publish never/);
  assert.match(w, /CSC_IDENTITY_AUTO_DISCOVERY: 'false'/);
  assert.match(w, /assembleDebug/);
  assert.doesNotMatch(w, /assembleRelease|bundleRelease/);
  assert.equal((w.match(/persist-credentials: false/g) ?? []).length, 3);
  assert.equal((w.match(/retention-days: 7/g) ?? []).length, 2);
});

test('packaging jobs wait for the Linux checks', async () => {
  const w = await code();
  assert.equal((w.match(/needs: checks/g) ?? []).length, 2);
});
