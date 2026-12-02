// Visual regression against the approved design baseline (docs/design/approved).
//
//   node apps/ui/scripts/visual.mjs                  run the end-to-end flow (needs a build),
//                                                    compare every approved screen, print a table
//   node apps/ui/scripts/visual.mjs --strict         pending baseline proposals count as failures
//   node apps/ui/scripts/visual.mjs --compare <dir>  no browser: compare the PNGs in <dir>
//                                                    (e.g. docs/ui/screenshots) with the baseline
//
// The screens are captured by the same steps as the end-to-end checks (e2e.mjs), because
// several approved screens show state reached through earlier steps (an added event, an
// opened dialog). Thresholds and method: docs/ui/VISUAL-REGRESSION.md. Diff images for
// failures are written to apps/ui/test-results/visual/ (git-ignored).
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHANNEL_THRESHOLD, MAX_DIFF_RATIO, comparePng } from './visual-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(root, '../..');
const approvedDir = path.join(repo, 'docs/design/approved');
const proposalsDir = path.join(repo, 'docs/ui/baseline-proposals');
const out = path.join(root, 'test-results/visual');
const args = process.argv.slice(2);
const strict = args.includes('--strict');

function table(screens) {
  const width = Math.max(...screens.map((s) => s.name.length));
  for (const s of screens) {
    const detail = s.status === 'no-baseline' ? '' : `${String(s.diffPixels).padStart(7)} px  max delta ${String(s.maxDelta).padStart(3)}${s.sizeMismatch ? '  SIZE MISMATCH' : ''}`;
    console.log(`  ${s.status.padEnd(11)} ${s.name.padEnd(width)}  ${detail}`);
  }
  const n = (st) => screens.filter((s) => s.status === st).length;
  console.log(`\n${n('match')} match the approved baseline, ${n('proposal')} match a pending proposal, ${n('fail')} differ, ${n('no-baseline')} without a baseline`);
  console.log(`(pixel differs when a channel differs by more than ${CHANNEL_THRESHOLD}; a screen passes with at most ${(MAX_DIFF_RATIO * 100).toFixed(3)}% differing pixels)`);
  return n('fail') + (strict ? n('proposal') : 0);
}

const compareIdx = args.indexOf('--compare');
if (compareIdx >= 0) {
  const dir = path.resolve(args[compareIdx + 1] ?? path.join(repo, 'docs/ui/screenshots'));
  const names = new Set(readdirSync(approvedDir).filter((f) => f.endsWith('.png')));
  if (existsSync(proposalsDir)) for (const f of readdirSync(proposalsDir).filter((f) => f.endsWith('.png'))) names.add(f);
  const screens = [];
  for (const file of [...names].sort()) {
    const name = file.replace(/\.png$/, '');
    const actualFile = path.join(dir, file);
    if (!existsSync(actualFile)) {
      screens.push({ name, status: 'fail', diffPixels: -1, maxDelta: -1, missing: true });
      continue;
    }
    const actual = readFileSync(actualFile);
    const approved = existsSync(path.join(approvedDir, file)) ? readFileSync(path.join(approvedDir, file)) : null;
    const proposal = existsSync(path.join(proposalsDir, file)) ? readFileSync(path.join(proposalsDir, file)) : null;
    const a = approved ? comparePng(actual, approved) : null;
    const p = !a?.pass && proposal ? comparePng(actual, proposal) : null;
    const status = a?.pass ? 'match' : p?.pass ? 'proposal' : 'fail';
    const best = status === 'proposal' ? p : (a ?? p);
    screens.push({ name, status, diffPixels: best.diffPixels, maxDelta: best.maxDelta, sizeMismatch: best.sizeMismatch });
    if (status === 'fail' && best.diffImage) {
      await mkdir(out, { recursive: true });
      await writeFile(path.join(out, `${name}.diff.png`), best.diffImage);
    }
  }
  console.log(`Comparing ${path.relative(repo, dir)} with docs/design/approved (proposals: docs/ui/baseline-proposals)\n`);
  process.exit(table(screens) ? 1 : 0);
}

// Full run: the end-to-end flow captures and compares every screen.
const e2e = spawnSync(process.execPath, [path.join(root, 'scripts/e2e.mjs'), ...(strict ? ['--strict-visual'] : []), ...args.filter((a) => a === '--screenshots')], {
  stdio: ['ignore', 'pipe', 'inherit'],
  encoding: 'utf8',
});
const reportFile = path.join(root, 'test-results/visual-report.json');
if (!existsSync(reportFile)) {
  process.stdout.write(e2e.stdout ?? '');
  console.error('No visual report was written (did the build run?).');
  process.exit(1);
}
const report = JSON.parse(readFileSync(reportFile, 'utf8'));
console.log('Visual regression against docs/design/approved\n');
const visualFailures = table(report.screens);
const otherFailures = (e2e.stdout ?? '').split('\n').filter((l) => l.includes('✗') && !l.includes('visual:'));
if (otherFailures.length) console.log(`\nNote: ${otherFailures.length} non-visual end-to-end check(s) also failed (run e2e.mjs for details).`);
process.exit(visualFailures ? 1 : 0);
