#!/usr/bin/env node
// Fails when a test was skipped for a reason that is not explicitly allowed.
//   node scripts/ci/check-skips.mjs <tap-output-file> [--allow <regex>]...
// The node:test TAP output marks skips as "ok N - name # SKIP reason". CI installs the
// Tesseract CLI and the baseline Chrome, so OCR tests that need them must run; only
// skips whose reason matches an --allow pattern (tools that wait on dependency
// approval, ISS-002) are accepted. Every skip is listed either way (ISS-037).
import { readFileSync } from 'node:fs';

const [file, ...rest] = process.argv.slice(2);
if (!file) {
  console.error('usage: check-skips.mjs <tap-output-file> [--allow <regex>]...');
  process.exit(2);
}
const allow = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === '--allow' && rest[i + 1]) allow.push(new RegExp(rest[++i], 'i'));
}
const skips = readFileSync(file, 'utf8')
  .split('\n')
  .map((line) => /^\s*ok \d+ - (.*?) # SKIP\s*(.*)$/.exec(line))
  .filter(Boolean)
  .map(([, name, reason]) => ({ name, reason: reason.trim() }));
const bad = skips.filter((s) => !allow.some((re) => re.test(s.reason)));
console.log(`${skips.length} skipped test(s); ${skips.length - bad.length} allowed, ${bad.length} not allowed`);
for (const s of skips) console.log(`  ${bad.includes(s) ? 'NOT ALLOWED' : 'allowed    '}  ${s.name}  (${s.reason || 'no reason given'})`);
process.exit(bad.length ? 1 : 0);
