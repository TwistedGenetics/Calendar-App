// Build-candidate manifest (ISS-063), used by .github/workflows/platform-candidates.yml.
// Plain Node, no dependencies, so every job can run it before or without `npm ci`.
//
//   node candidate-manifest.mjs part --platform <id> --file <installer> --checks <checks.txt>
//        --started <epoch s> --runner <label> --out <part.json>
//     checks.txt: one line per check, "ok|<name>|<detail>" or "fail|<name>|<detail>".
//     Records the installer's file name, size and SHA-256 (the installer itself is NOT copied).
//   node candidate-manifest.mjs merge --dir <parts dir> --out <manifest.json> --md <summary.md>
//        [--commit <sha>] [--ref <ref>] [--uploaded <true|false>] [--jobs "<job> <result>, ..."]
//     Merges the parts and writes a Markdown summary (sizes, checksums, checks, minutes).
//     Exits 1 when a part is missing, any check failed or any job did not succeed.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLATFORMS = ['pwa', 'macos', 'ios', 'android'];
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;

export function parseChecks(text) {
  const checks = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const [status, name, ...rest] = line.split('|');
    if ((status !== 'ok' && status !== 'fail') || !name) throw new Error(`Bad check line: ${line.slice(0, 80)}`);
    checks.push({ ok: status === 'ok', name: name.trim().slice(0, 200), detail: rest.join('|').trim().slice(0, 500) });
  }
  return checks;
}

async function sha256File(file) {
  const hash = createHash('sha256');
  await new Promise((resolve, reject) => {
    createReadStream(file).on('data', (d) => hash.update(d)).on('end', resolve).on('error', reject);
  });
  return hash.digest('hex');
}

export async function makePart({ platform, file, checksText, started, finished, runner }) {
  if (!PLATFORMS.includes(platform)) throw new Error(`Unknown platform ${platform}`);
  const base = path.basename(file);
  if (!NAME.test(base)) throw new Error('Unexpected installer file name');
  const info = await stat(file);
  return {
    platform,
    installer: { file: base, bytes: info.size, sha256: await sha256File(file) },
    checks: parseChecks(checksText),
    runner,
    minutes: Math.max(0, Math.round(((finished - started) / 60) * 10) / 10),
  };
}

/** "checks success, pwa failure" -> { checks: 'success', pwa: 'failure' } */
export function parseJobs(text) {
  const jobs = {};
  for (const entry of (text ?? '').split(',')) {
    const [name, result, ...extra] = entry.trim().split(/\s+/);
    if (!name) continue;
    if (!result || extra.length || !/^[a-z0-9-]+$/.test(name) || !/^[a-z]+$/.test(result)) throw new Error(`Bad job entry: ${entry.slice(0, 80)}`);
    jobs[name] = result;
  }
  return jobs;
}

export function mergeParts(parts, meta = {}) {
  const byPlatform = Object.fromEntries(parts.map((p) => [p.platform, p]));
  const missing = PLATFORMS.filter((p) => !byPlatform[p]);
  const failed = parts.flatMap((p) => p.checks.filter((c) => !c.ok).map((c) => `${p.platform}: ${c.name}`));
  const jobs = meta.jobs ?? {};
  const jobsNotSucceeded = Object.entries(jobs).filter(([, r]) => r !== 'success').map(([n, r]) => `${n} ${r}`);
  return {
    schema: 1,
    commit: meta.commit ?? null,
    ref: meta.ref ?? null,
    installersUploaded: meta.uploaded === true,
    ok: missing.length === 0 && failed.length === 0 && jobsNotSucceeded.length === 0,
    missing,
    failed,
    jobs,
    jobsNotSucceeded,
    platforms: PLATFORMS.filter((p) => byPlatform[p]).map((p) => byPlatform[p]),
    minutes: {
      total: Math.round(parts.reduce((s, p) => s + p.minutes, 0) * 10) / 10,
      macos: Math.round(parts.filter((p) => /macos/i.test(p.runner)).reduce((s, p) => s + p.minutes, 0) * 10) / 10,
    },
  };
}

export function summaryMarkdown(m) {
  const lines = [
    `# Build candidate ${m.ok ? 'verified' : 'NOT verified'}`,
    '',
    `Commit \`${m.commit ?? '?'}\` (${m.ref ?? '?'}). Installers: **${m.installersUploaded ? 'uploaded as artifacts kept 3 days (manual run by the owner)' : 'not uploaded (manifest and logs only)'}**.`,
    '',
    '| Platform | Installer | Bytes | SHA-256 | Checks | Runner | Minutes |',
    '| --- | --- | ---: | --- | --- | --- | ---: |',
    ...m.platforms.map((p) => `| ${p.platform} | \`${p.installer.file}\` | ${p.installer.bytes} | \`${p.installer.sha256}\` | ${p.checks.filter((c) => c.ok).length}/${p.checks.length} | ${p.runner} | ${p.minutes} |`),
    '',
    `Build minutes (measured inside the jobs, excluding the checks job): ${m.minutes.total}, of which macOS ${m.minutes.macos}. Standard GitHub-hosted runners are free for public repositories.`,
  ];
  if (m.missing.length) lines.push('', `Missing: ${m.missing.join(', ')}`);
  if (m.jobsNotSucceeded?.length) lines.push('', `Jobs that did not succeed: ${m.jobsNotSucceeded.join(', ')}`);
  for (const p of m.platforms) {
    lines.push('', `## ${p.platform}`, '');
    for (const c of p.checks) lines.push(`- ${c.ok ? 'ok' : '**FAIL**'}: ${c.name}${c.detail ? ` (${c.detail})` : ''}`);
  }
  return `${lines.join('\n')}\n`;
}

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--')) throw new Error(`Unexpected argument ${argv[i]}`);
    out[argv[i].slice(2)] = argv[i + 1];
  }
  return out;
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const a = args(rest);
  if (command === 'part') {
    const part = await makePart({
      platform: a.platform,
      file: a.file,
      checksText: await readFile(a.checks, 'utf8'),
      started: Number(a.started),
      finished: Math.floor(Date.now() / 1000),
      runner: a.runner ?? 'unknown',
    });
    await mkdir(path.dirname(a.out), { recursive: true });
    await writeFile(a.out, `${JSON.stringify(part, null, 2)}\n`);
    process.stdout.write(`${part.platform}: ${part.installer.file} ${part.installer.bytes} bytes sha256 ${part.installer.sha256}\n`);
    process.exit(part.checks.every((c) => c.ok) ? 0 : 1);
  } else if (command === 'merge') {
    const parts = [];
    for (const name of (await readdir(a.dir)).filter((f) => f.endsWith('.json')).sort()) parts.push(JSON.parse(await readFile(path.join(a.dir, name), 'utf8')));
    const manifest = mergeParts(parts, { commit: a.commit, ref: a.ref, uploaded: a.uploaded === 'true', jobs: parseJobs(a.jobs) });
    await writeFile(a.out, `${JSON.stringify(manifest, null, 2)}\n`);
    await writeFile(a.md, summaryMarkdown(manifest));
    process.stdout.write(summaryMarkdown(manifest));
    process.exit(manifest.ok ? 0 : 1);
  } else {
    throw new Error('usage: candidate-manifest.mjs part|merge ...');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
