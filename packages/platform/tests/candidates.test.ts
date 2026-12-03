import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
// Plain Node module (runs in CI before `npm ci`); typed loosely here.
// @ts-expect-error no declaration file for the .mjs tool
import * as manifestTool from '../tooling/candidate-manifest.mjs';

const run = promisify(execFile);
const tooling = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../tooling');
const MANIFEST = path.join(tooling, 'candidate-manifest.mjs');
type Part = { platform: string; installer: { file: string; bytes: number; sha256: string }; checks: { ok: boolean; name: string; detail: string }[]; runner: string; minutes: number };
const tool = manifestTool as {
  PLATFORMS: string[];
  parseChecks(text: string): Part['checks'];
  parseJobs(text: string | undefined): Record<string, string>;
  makePart(input: { platform: string; file: string; checksText: string; started: number; finished: number; runner: string }): Promise<Part>;
  mergeParts(parts: Part[], meta?: { commit?: string; ref?: string; uploaded?: boolean; jobs?: Record<string, string>; serverOrigin?: string | null; advisory?: string[] }): {
    ok: boolean; missing: string[]; failed: string[]; jobsNotSucceeded: string[]; installersUploaded: boolean; platforms: Part[]; minutes: { total: number; macos: number }; serverOrigin: string | null; advisory: string[];
  };
  summaryMarkdown(manifest: ReturnType<typeof tool.mergeParts>): string;
  normaliseServerOrigin(value: string | undefined): string | null;
  assemblePackage(manifest: unknown, installersDir: string, outDir: string): Promise<string[]>;
  checkCandidateSettings(input: { upload?: boolean; beta?: boolean; diagnostics?: boolean; server?: string }): { ok: boolean; errors: string[]; notes: string[]; serverOrigin: string | null };
};

async function tempDir(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), 'synclife-candidate-'));
}

const part = (platform: string, runner: string, minutes: number, ok = true): Part => ({
  platform,
  installer: { file: `SyncLife-${platform}.bin`, bytes: 10, sha256: '0'.repeat(64) },
  checks: [{ ok, name: 'a check', detail: '' }],
  runner,
  minutes,
});

test('check lines: ok/fail with a name; anything else is rejected', () => {
  assert.deepEqual(tool.parseChecks('ok|zip intact|No errors\n\nfail|signature|bad | detail\n'), [
    { ok: true, name: 'zip intact', detail: 'No errors' },
    { ok: false, name: 'signature', detail: 'bad | detail' },
  ]);
  assert.throws(() => tool.parseChecks('passed|x|y'));
  assert.throws(() => tool.parseChecks('ok||y'));
});

test('a part records the installer name, size and SHA-256 but never copies it', async () => {
  const dir = await tempDir();
  try {
    const file = path.join(dir, 'SyncLife-unsigned-Release.ipa');
    const bytes = Buffer.from('synthetic installer bytes');
    await writeFile(file, bytes);
    const p = await tool.makePart({ platform: 'ios', file, checksText: 'ok|IPA is intact|ok\n', started: 1000, finished: 1000 + 333, runner: 'macos-15' });
    assert.deepEqual(p.installer, { file: 'SyncLife-unsigned-Release.ipa', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    assert.equal(p.minutes, 5.6);
    assert.equal(JSON.stringify(p).includes('synthetic installer bytes'), false);
    await assert.rejects(tool.makePart({ platform: 'windows', file, checksText: '', started: 0, finished: 0, runner: 'x' }));
    const odd = path.join(dir, 'bad name;rm.apk');
    await writeFile(odd, 'x');
    await assert.rejects(tool.makePart({ platform: 'android', file: odd, checksText: '', started: 0, finished: 0, runner: 'x' }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('merge: verified only with all four parts, every check ok and every job successful', () => {
  const all = [part('pwa', 'ubuntu-24.04', 3.2), part('macos', 'macos-15', 8.4), part('ios', 'macos-15', 17.1), part('android', 'ubuntu-24.04', 11)];
  const jobs = tool.parseJobs('checks success, pwa success, macos-dmg success, ios-ipa success, android-apk success');
  const good = tool.mergeParts(all, { commit: 'abc', ref: 'candidate/x', uploaded: false, jobs });
  assert.equal(good.ok, true);
  assert.deepEqual(good.platforms.map((p) => p.platform), tool.PLATFORMS);
  assert.deepEqual(good.minutes, { total: 39.7, macos: 25.5 });
  assert.equal(good.installersUploaded, false);
  const md = tool.summaryMarkdown(good);
  assert.match(md, /^# Build candidate verified/);
  assert.match(md, /not uploaded \(manifest and logs only\)/);
  assert.match(md, /of which macOS 25\.5/);

  const missing = tool.mergeParts(all.slice(1), { jobs });
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.missing, ['pwa']);

  const failed = tool.mergeParts([...all.slice(0, 3), part('android', 'ubuntu-24.04', 1, false)], { jobs });
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.failed, ['android: a check']);
  assert.match(tool.summaryMarkdown(failed), /\*\*FAIL\*\*: a check/);

  const jobFailed = tool.mergeParts(all, { jobs: { ...jobs, checks: 'failure' } });
  assert.equal(jobFailed.ok, false);
  assert.deepEqual(jobFailed.jobsNotSucceeded, ['checks failure']);
  assert.throws(() => tool.parseJobs('checks; rm -rf'));
});

test('CLI: part fails the job on a failed check (after writing the part); merge writes JSON and Markdown', async () => {
  const dir = await tempDir();
  try {
    await writeFile(path.join(dir, 'SyncLife-pwa.zip'), 'zip');
    await writeFile(path.join(dir, 'checks.txt'), 'ok|zip is intact|ok\nfail|checksums|1 computed checksum did NOT match\n');
    const failing = await run(process.execPath, [MANIFEST, 'part', '--platform', 'pwa', '--file', path.join(dir, 'SyncLife-pwa.zip'), '--checks', path.join(dir, 'checks.txt'), '--started', String(Math.floor(Date.now() / 1000)), '--runner', 'ubuntu-24.04', '--out', path.join(dir, 'parts/pwa.json')]).then(
      () => 0,
      (e: { code: number }) => e.code,
    );
    assert.equal(failing, 1);
    const written = JSON.parse(await readFile(path.join(dir, 'parts/pwa.json'), 'utf8')) as Part;
    assert.equal(written.checks[1]?.ok, false);

    const merged = await run(process.execPath, [MANIFEST, 'merge', '--dir', path.join(dir, 'parts'), '--out', path.join(dir, 'm.json'), '--md', path.join(dir, 'm.md'), '--commit', 'abc', '--ref', 'candidate/t', '--uploaded', 'false', '--jobs', 'checks success, pwa failure']).then(
      () => 0,
      (e: { code: number }) => e.code,
    );
    assert.equal(merged, 1);
    const m = JSON.parse(await readFile(path.join(dir, 'm.json'), 'utf8')) as { ok: boolean; missing: string[]; jobsNotSucceeded: string[] };
    assert.equal(m.ok, false);
    assert.deepEqual(m.missing, ['macos', 'ios', 'android']);
    assert.deepEqual(m.jobsNotSucceeded, ['pwa failure']);
    assert.match(await readFile(path.join(dir, 'm.md'), 'utf8'), /NOT verified/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('candidate-check.sh records every check, keeps going after a failure and sanitises the line', async () => {
  const dir = await tempDir();
  try {
    const script = [
      `. '${path.join(tooling, 'candidate-check.sh')}'`,
      "check 'passes' echo 'all good'",
      "check 'fails|with a pipe' bash -c 'echo first; echo \"last | line\"; exit 3'",
      "check 'after a failure' true",
    ].join('\n');
    const { stdout } = await run('bash', ['-eo', 'pipefail', '-c', script], { cwd: dir });
    assert.match(stdout, /fail: fails\/with a pipe/);
    assert.equal(await readFile(path.join(dir, 'checks.txt'), 'utf8'), 'ok|passes|all good\nfail|fails/with a pipe|last / line\nok|after a failure|\n');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('pwa-zip.sh: every file checksummed (the list itself excluded), the same folder gives the same zip', async () => {
  const dir = await tempDir();
  try {
    const dist = path.join(dir, 'dist');
    await mkdir(path.join(dist, 'ocr'), { recursive: true });
    await writeFile(path.join(dist, 'index.html'), '<!doctype html><title>synthetic</title>');
    await writeFile(path.join(dist, 'ocr/worker.js'), 'self.onmessage = () => {};');
    await run('bash', [path.join(tooling, 'pwa-zip.sh'), dist, path.join(dir, 'a.zip')]);
    const sums = await readFile(path.join(dist, 'SHA256SUMS.txt'), 'utf8');
    assert.deepEqual(sums.trim().split('\n').map((l) => l.split('  ')[1]), ['index.html', 'ocr/worker.js']);
    await run('sha256sum', ['-c', '--quiet', 'SHA256SUMS.txt'], { cwd: dist });
    await new Promise((r) => setTimeout(r, 1100));
    await run('bash', [path.join(tooling, 'pwa-zip.sh'), dist, path.join(dir, 'b.zip')]);
    const hash = async (f: string) => createHash('sha256').update(await readFile(path.join(dir, f))).digest('hex');
    assert.equal(await hash('a.zip'), await hash('b.zip'));
    const { stdout } = await run('unzip', ['-Z1', path.join(dir, 'a.zip')]);
    assert.deepEqual(stdout.trim().split('\n'), ['SHA256SUMS.txt', 'index.html', 'ocr/worker.js']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('settings: installers for everyday use need the household server; device-test and verification runs may be demo-only', () => {
  assert.equal(tool.normaliseServerOrigin(''), null);
  assert.equal(tool.normaliseServerOrigin(undefined), null);
  assert.equal(tool.normaliseServerOrigin(' https://sync.example.org/ '), 'https://sync.example.org');
  assert.equal(tool.normaliseServerOrigin('https://sync.example.org:8443'), 'https://sync.example.org:8443');
  for (const bad of ['http://sync.example.org', 'https://sync.example.org/api', 'https://user:pw@sync.example.org', 'https://*.example.org', 'sync.example.org', "https://a.test 'unsafe-inline'"]) {
    assert.throws(() => tool.normaliseServerOrigin(bad), /bare https origin/, bad);
  }

  const everyday = tool.checkCandidateSettings({ upload: true, diagnostics: false, server: '' });
  assert.equal(everyday.ok, false);
  assert.match(everyday.errors[0] ?? '', /SYNCLIFE_SERVER_ORIGIN/);
  assert.match(everyday.errors[0] ?? '', /tick diagnostics/);

  const beta = tool.checkCandidateSettings({ upload: true, diagnostics: false, server: 'https://sync.example.org' });
  assert.deepEqual([beta.ok, beta.serverOrigin], [true, 'https://sync.example.org']);
  assert.ok(beta.notes.some((n) => n.includes('connect-src in every shell')));

  const deviceTest = tool.checkCandidateSettings({ upload: true, diagnostics: true, server: '' });
  assert.deepEqual([deviceTest.ok, deviceTest.serverOrigin], [true, null]);
  assert.ok(deviceTest.notes.some((n) => /demo/.test(n)));

  assert.equal(tool.checkCandidateSettings({ upload: false, diagnostics: false, server: '' }).ok, true, 'a push only verifies');
  const typo = tool.checkCandidateSettings({ upload: false, server: 'https://sync.example.org/path' });
  assert.equal(typo.ok, false, 'a wrong origin stops every run before anything is built');
  assert.equal(typo.errors.length, 1);
});

test('CLI settings: writes the normalised origin for the build jobs; the manifest records the server and advisory notes', async () => {
  const dir = await tempDir();
  try {
    const out = path.join(dir, 'github-output');
    await writeFile(out, '');
    await run(process.execPath, [MANIFEST, 'settings', '--upload', 'true', '--diagnostics', 'false', '--server', 'https://sync.example.org/', '--output', out]);
    assert.equal(await readFile(out, 'utf8'), 'server_origin=https://sync.example.org\n');
    const refused = await run(process.execPath, [MANIFEST, 'settings', '--upload', 'true', '--diagnostics', 'false', '--server', '', '--output', out]).then(
      () => ({ code: 0, stdout: '' }),
      (e: { code: number; stdout: string }) => e,
    );
    assert.equal(refused.code, 1);
    assert.match(refused.stdout, /::error title=Candidate settings::Installers for everyday use need the household server/);
    assert.equal(await readFile(out, 'utf8'), 'server_origin=https://sync.example.org\n', 'nothing written for a refused run');

    const m = tool.mergeParts([part('pwa', 'ubuntu-24.04', 1)], { serverOrigin: 'https://sync.example.org', advisory: ['Type checks: failure'] });
    assert.equal(m.serverOrigin, 'https://sync.example.org');
    const md = tool.summaryMarkdown(m);
    assert.match(md, /Household server \(in every shell's connect-src\): `https:\/\/sync\.example\.org`/);
    assert.match(md, /Advisory \(does not fail the candidate\): Type checks: failure/);
    assert.match(tool.summaryMarkdown(tool.mergeParts([], {})), /Household server: \*\*none\*\*/);
    assert.equal(tool.mergeParts([part('pwa', 'x', 1), part('macos', 'macos-15', 1), part('ios', 'macos-15', 1), part('android', 'x', 1)], { advisory: ['x'] }).ok, true, 'advisory notes never fail the merge');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('beta mode: demo-only (a server origin stops the run), never combined with the owner run; the manifest says which mode', () => {
  const beta = tool.checkCandidateSettings({ beta: true, server: '' });
  assert.equal(beta.ok, true);
  assert.ok(beta.notes.some((n) => /beta packages for personal testing .*demo data only/.test(n)));
  const withServer = tool.checkCandidateSettings({ beta: true, server: 'https://sync.example.org' });
  assert.equal(withServer.ok, false);
  assert.match(withServer.errors.join(' '), /Beta packages are demo-only/);
  assert.equal(tool.checkCandidateSettings({ beta: true, upload: true }).ok, false);
  const m = tool.mergeParts([], { beta: true } as never) as unknown as { mode: string; installersUploaded: boolean };
  assert.deepEqual([m.mode, m.installersUploaded], ['beta', true]);
  assert.match(tool.summaryMarkdown(m as never), /kept 14 days \(beta branch, demo data only\)/);
  assert.equal((tool.mergeParts([], {}) as unknown as { mode: string }).mode, 'verify');
  assert.equal((tool.mergeParts([], { uploaded: true }) as unknown as { mode: string }).mode, 'owner');
});

test('beta package: only from a fully verified manifest, and only files identical to the ones the jobs verified', async () => {
  const dir = await tempDir();
  try {
    const names: Record<string, string> = { pwa: 'SyncLife-pwa.zip', macos: 'SYNC-LIFE-0.1.0-arm64-adhoc.dmg', ios: 'SyncLife-unsigned-Release.ipa', android: 'SyncLife-debug-7.apk' };
    const parts: Part[] = [];
    for (const platform of tool.PLATFORMS) {
      const folder = path.join(dir, 'in', `installer-${platform}`);
      await mkdir(folder, { recursive: true });
      const file = path.join(folder, names[platform]!);
      await writeFile(file, `synthetic ${platform}`);
      parts.push(await tool.makePart({ platform, file, checksText: 'ok|a check|ok\n', started: 0, finished: 60, runner: 'x' }));
    }
    const manifest = tool.mergeParts(parts, {});
    const lines = await tool.assemblePackage(manifest, path.join(dir, 'in'), path.join(dir, 'out'));
    assert.equal(lines.length, 4);
    await run('sha256sum', ['-c', '--quiet', 'SHA256SUMS.txt'], { cwd: path.join(dir, 'out') });
    assert.equal(await readFile(path.join(dir, 'out', names.ios!), 'utf8'), 'synthetic ios');

    await assert.rejects(tool.assemblePackage({ ...manifest, ok: false }, path.join(dir, 'in'), path.join(dir, 'out2')), /not a fully verified candidate/);
    await assert.rejects(tool.assemblePackage(tool.mergeParts(parts.slice(1), {}), path.join(dir, 'in'), path.join(dir, 'out3')), /not a fully verified candidate/);
    await writeFile(path.join(dir, 'in', 'installer-android', names.android!), 'swapped after the checks');
    await assert.rejects(tool.assemblePackage(manifest, path.join(dir, 'in'), path.join(dir, 'out4')), /differs from the one its job verified/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('each part states how the package reads rota photos, and the summary repeats it', async () => {
  const dir = await tempDir();
  try {
    const file = path.join(dir, 'SyncLife-pwa.zip');
    await writeFile(file, 'zip');
    const p = (await tool.makePart({ platform: 'pwa', file, checksText: 'ok|x|y\n', started: 0, finished: 1, runner: 'x', ocr: 'WebAssembly Tesseract on the device, on by default' } as never)) as Part & { ocr: string };
    assert.equal(p.ocr, 'WebAssembly Tesseract on the device, on by default');
    assert.match(tool.summaryMarkdown(tool.mergeParts([p], {})), /Rota photos: WebAssembly Tesseract on the device, on by default\./);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
