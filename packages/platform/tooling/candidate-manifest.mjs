// Build-candidate manifest (ISS-063), used by .github/workflows/platform-candidates.yml.
// Plain Node, no dependencies, so every job can run it before or without `npm ci`.
//
//   node candidate-manifest.mjs part --platform <id> --file <installer> --checks <checks.txt>
//        --started <epoch s> --runner <label> --out <part.json>
//     checks.txt: one line per check, "ok|<name>|<detail>" or "fail|<name>|<detail>".
//     Records the installer's file name, size and SHA-256 (the installer itself is NOT copied).
//   node candidate-manifest.mjs merge --dir <parts dir> --out <manifest.json> --md <summary.md>
//        [--commit <sha>] [--ref <ref>] [--uploaded <true|false>] [--jobs "<job> <result>, ..."]
//        [--server <origin or empty>] [--advisory "<note>"]
//     Merges the parts and writes a Markdown summary (sizes, checksums, checks, minutes,
//     household server). Exits 1 when a part is missing, any check failed or any job did
//     not succeed. Advisory notes are listed but never fail the merge.
//   node candidate-manifest.mjs settings --upload <true|false> --diagnostics <true|false>
//        [--server <origin or empty>] [--output <GitHub output file>]
//     Checks the run's settings before anything is built (see checkCandidateSettings).
//     Exits 1 with a message for the owner when they cannot give a usable candidate.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { appendFile, copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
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

export async function makePart({ platform, file, checksText, started, finished, runner, ocr }) {
  if (!PLATFORMS.includes(platform)) throw new Error(`Unknown platform ${platform}`);
  const base = path.basename(file);
  if (!NAME.test(base)) throw new Error('Unexpected installer file name');
  const info = await stat(file);
  return {
    platform,
    installer: { file: base, bytes: info.size, sha256: await sha256File(file) },
    checks: parseChecks(checksText),
    // How this package reads rota photos (stated by the job that built it; its checks prove the files).
    ocr: typeof ocr === 'string' && ocr ? ocr.slice(0, 200) : null,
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

/** Same rule as every shell's build: a bare https origin, optionally with a port. */
export function normaliseServerOrigin(value) {
  const text = String(value ?? '').trim();
  if (text === '') return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    url = null;
  }
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || text.includes('*') || text.replace(/\/$/, '') !== url.origin) {
    throw new Error(`SYNCLIFE_SERVER_ORIGIN must be a bare https origin such as https://sync.example.org (no path, no trailing text); got ${JSON.stringify(text.slice(0, 80))}.`);
  }
  return url.origin;
}

/**
 * The run's settings, checked before anything is built. Installers meant for everyday use
 * (upload_installers without diagnostics) need the household server: without it every
 * shell's connect-src allows only the app itself, so the apps show the demo and cannot
 * sign in anywhere. Device-test builds (diagnostics) may be demo-only.
 */
export function checkCandidateSettings({ upload = false, beta = false, diagnostics = false, server = '' } = {}) {
  const errors = [];
  let serverOrigin = null;
  try {
    serverOrigin = normaliseServerOrigin(server);
  } catch (error) {
    errors.push(error.message);
  }
  if (beta && upload) errors.push('A run is either a beta push or a manual owner run, never both.');
  if (beta && serverOrigin !== null) {
    errors.push(
      'Beta packages are demo-only (fictional data, no server): remove the repository variable SYNCLIFE_SERVER_ORIGIN before pushing a beta/** branch. ' +
        'Installers for a household server come from the manual owner run.',
    );
  }
  if (!beta && upload && !diagnostics && serverOrigin === null && errors.length === 0) {
    errors.push(
      'Installers for everyday use need the household server, or the apps can only show the demo. ' +
        'Set the repository variable SYNCLIFE_SERVER_ORIGIN (Settings > Secrets and variables > Actions > Variables) to its https origin, ' +
        'or tick diagnostics for a device-test build with demo data only.',
    );
  }
  const purpose = beta
    ? 'beta packages for personal testing (installers uploaded for 14 days, demo data only)'
    : upload
      ? diagnostics
        ? 'device-test installers (diagnostics on)'
        : 'installers for everyday use'
      : 'verification only (no installers uploaded)';
  const notes = [`Purpose: ${purpose}.`, serverOrigin ? `Household server (connect-src in every shell): ${serverOrigin}.` : 'Household server: none. The apps show the demo and cannot sign in to a server.'];
  return { ok: errors.length === 0, errors, notes, serverOrigin };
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
    installersUploaded: meta.uploaded === true || meta.beta === true,
    mode: meta.beta === true ? 'beta' : meta.uploaded === true ? 'owner' : 'verify',
    ok: missing.length === 0 && failed.length === 0 && jobsNotSucceeded.length === 0,
    missing,
    failed,
    jobs,
    jobsNotSucceeded,
    serverOrigin: meta.serverOrigin ?? null,
    advisory: meta.advisory ?? [],
    platforms: PLATFORMS.filter((p) => byPlatform[p]).map((p) => byPlatform[p]),
    minutes: {
      total: Math.round(parts.reduce((s, p) => s + p.minutes, 0) * 10) / 10,
      macos: Math.round(parts.filter((p) => /macos/i.test(p.runner)).reduce((s, p) => s + p.minutes, 0) * 10) / 10,
    },
  };
}

async function findFile(dir, name) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = await findFile(full, name);
      if (found) return found;
    } else if (entry.name === name) return full;
  }
  return null;
}

/**
 * The combined beta package: copies the four installers named in a VERIFIED manifest
 * from the downloaded artifacts into `outDir` and writes SHA256SUMS.txt. Refuses unless
 * the manifest is ok and every file has exactly the size and SHA-256 its build job recorded.
 */
export async function assemblePackage(manifest, installersDir, outDir) {
  if (!manifest || manifest.ok !== true || manifest.platforms?.length !== PLATFORMS.length) throw new Error('The manifest is not a fully verified candidate; no package is made.');
  await mkdir(outDir, { recursive: true });
  const lines = [];
  for (const p of manifest.platforms) {
    if (!NAME.test(p.installer.file)) throw new Error('Unexpected installer file name');
    const source = await findFile(installersDir, p.installer.file);
    if (!source) throw new Error(`Installer for ${p.platform} not found: ${p.installer.file}`);
    const info = await stat(source);
    const sha = await sha256File(source);
    if (info.size !== p.installer.bytes || sha !== p.installer.sha256) throw new Error(`Installer for ${p.platform} differs from the one its job verified`);
    await copyFile(source, path.join(outDir, p.installer.file));
    lines.push(`${sha}  ${p.installer.file}`);
  }
  await writeFile(path.join(outDir, 'SHA256SUMS.txt'), lines.join('\n') + '\n');
  return lines;
}

export function summaryMarkdown(m) {
  const lines = [
    `# Build candidate ${m.ok ? 'verified' : 'NOT verified'}`,
    '',
    `Commit \`${m.commit ?? '?'}\` (${m.ref ?? '?'}). Installers: **${m.mode === 'beta' ? 'uploaded as artifacts kept 14 days (beta branch, demo data only)' : m.installersUploaded ? 'uploaded as artifacts kept 3 days (manual run by the owner)' : 'not uploaded (manifest and logs only)'}**.`,
    '',
    '| Platform | Installer | Bytes | SHA-256 | Checks | Runner | Minutes |',
    '| --- | --- | ---: | --- | --- | --- | ---: |',
    ...m.platforms.map((p) => `| ${p.platform} | \`${p.installer.file}\` | ${p.installer.bytes} | \`${p.installer.sha256}\` | ${p.checks.filter((c) => c.ok).length}/${p.checks.length} | ${p.runner} | ${p.minutes} |`),
    '',
    m.serverOrigin ? `Household server (in every shell's connect-src): \`${m.serverOrigin}\`.` : 'Household server: **none**. The apps show the demo and cannot sign in to a server.',
    '',
    `Build minutes (measured inside the jobs, excluding the checks job): ${m.minutes.total}, of which macOS ${m.minutes.macos}. Standard GitHub-hosted runners are free for public repositories.`,
  ];
  if (m.missing.length) lines.push('', `Missing: ${m.missing.join(', ')}`);
  if (m.jobsNotSucceeded?.length) lines.push('', `Jobs that did not succeed: ${m.jobsNotSucceeded.join(', ')}`);
  for (const note of m.advisory ?? []) lines.push('', `Advisory (does not fail the candidate): ${note}`);
  for (const p of m.platforms) {
    lines.push('', `## ${p.platform}`, '');
    if (p.ocr) lines.push(`Rota photos: ${p.ocr}.`, '');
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
      ocr: a.ocr,
    });
    await mkdir(path.dirname(a.out), { recursive: true });
    await writeFile(a.out, `${JSON.stringify(part, null, 2)}\n`);
    process.stdout.write(`${part.platform}: ${part.installer.file} ${part.installer.bytes} bytes sha256 ${part.installer.sha256}\n`);
    process.exit(part.checks.every((c) => c.ok) ? 0 : 1);
  } else if (command === 'merge') {
    const parts = [];
    for (const name of (await readdir(a.dir)).filter((f) => f.endsWith('.json')).sort()) parts.push(JSON.parse(await readFile(path.join(a.dir, name), 'utf8')));
    const manifest = mergeParts(parts, {
      commit: a.commit,
      ref: a.ref,
      uploaded: a.uploaded === 'true',
      beta: a.beta === 'true',
      jobs: parseJobs(a.jobs),
      serverOrigin: normaliseServerOrigin(a.server),
      advisory: a.advisory ? [a.advisory.slice(0, 300)] : [],
    });
    await writeFile(a.out, `${JSON.stringify(manifest, null, 2)}\n`);
    await writeFile(a.md, summaryMarkdown(manifest));
    process.stdout.write(summaryMarkdown(manifest));
    process.exit(manifest.ok ? 0 : 1);
  } else if (command === 'package') {
    const manifest = JSON.parse(await readFile(a.manifest, 'utf8'));
    const lines = await assemblePackage(manifest, a.installers, a.out);
    process.stdout.write(lines.join('\n') + '\n');
  } else if (command === 'settings') {
    const r = checkCandidateSettings({ upload: a.upload === 'true', beta: a.beta === 'true', diagnostics: a.diagnostics === 'true', server: a.server ?? '' });
    // The normalised origin for the build jobs (GitHub step output file).
    if (a.output && r.ok) await appendFile(a.output, `server_origin=${r.serverOrigin ?? ''}\n`);
    for (const note of r.notes) process.stdout.write(`${note}\n`);
    for (const e of r.errors) process.stdout.write(`::error title=Candidate settings::${e}\n`);
    process.exit(r.ok ? 0 : 1);
  } else {
    throw new Error('usage: candidate-manifest.mjs part|merge|settings ...');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
