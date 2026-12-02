// ISS-062: the real-world acceptance harness. Its folders are git-ignored (checked with git
// itself), the truth file is validated without echoing it, and the harness runs end to end
// on a synthetic set in the owner's format (CI), reporting counts only unless asked.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deleteDocuments, formatReport, loadTruth, runAcceptance, trackedByGit } from '../acceptance/harness';
import { writeSyntheticSet } from '../acceptance/synthetic';
import { parseTruth, TRUTH_FORMAT } from '../acceptance/truth';
import { available, chrome, closeChrome, needTools } from './helpers/tools';

after(closeChrome);
const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
const acceptance = join(pkg, 'acceptance');

const inGit = (() => {
  try {
    execFileSync('git', ['-C', pkg, 'rev-parse', '--is-inside-work-tree'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

test('ISS-062: documents, truth files and reports in the acceptance folder are git-ignored; the harness source is not', (t) => {
  if (!inGit) return t.skip('not a git checkout');
  const ignored = (p: string) => {
    try {
      execFileSync('git', ['-C', pkg, 'check-ignore', '-q', p], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
  for (const p of ['private/IMG_0001.jpg', 'private/truth.json', 'private/rota.pdf', 'truth.json', 'photo.heic', 'scan.png', 'out/report.json', 'my-rotas/week1.jpg']) {
    assert.ok(ignored(join(acceptance, p)), `${p} must be ignored`);
    assert.equal(trackedByGit(join(acceptance, p)), false);
  }
  for (const p of ['.gitignore', 'harness.ts', 'truth.ts', 'run.ts', 'synthetic.ts']) assert.ok(!ignored(join(acceptance, p)), `${p} must be tracked`);
  // The package's own rule, not only the repository's `private/` rule, covers the folder.
  const rules = execFileSync('git', ['-C', pkg, 'check-ignore', '-v', join(acceptance, 'out/report.json')], { encoding: 'utf8' });
  assert.match(rules, /acceptance\/\.gitignore/);
  // A folder git would commit is refused before anything is read.
  const refused = loadTruth(join(pkg, 'fixtures'));
  assert.ok(!refused.ok && /does not ignore/.test(refused.issues[0]!));
});

test('ISS-062: the truth file is validated; problems name the field, never the content', () => {
  const good = {
    format: TRUTH_FORMAT,
    version: 1,
    template: { personAliases: ['Secret Person'], zone: 'Europe/London', codes: [{ code: 'E', label: 'Early', kind: 'shift', start: '07:00', end: '15:00' }, { code: 'AL', label: 'Leave', kind: 'leave', aliases: ['HOL'] }] },
    otherNames: ['Hidden Colleague'],
    documents: [{ file: 'week 1.jpg', entries: [{ date: '2026-12-07', code: 'E' }, { date: '2026-12-08', code: 'e', start: '08:00' }, { date: '2026-12-09', code: 'hol' }] }],
  };
  const ok = parseTruth(JSON.stringify(good));
  assert.ok(ok.ok, JSON.stringify(!ok.ok && ok.issues));
  assert.deepEqual(ok.value.expected[0], [
    { date: '2026-12-07', kind: 'shift', code: 'E', start: '07:00', end: '15:00', endsNextDay: false },
    { date: '2026-12-08', kind: 'shift', code: 'E', start: '08:00', end: '15:00', endsNextDay: false },
    { date: '2026-12-09', kind: 'leave', code: 'AL', start: null, end: null, endsNextDay: false },
  ]);
  const bad = (patch: (x: typeof good) => unknown, pattern: RegExp) => {
    const r = parseTruth(JSON.stringify(patch(structuredClone(good))));
    assert.ok(!r.ok, pattern.source);
    assert.ok(r.issues.some((i) => pattern.test(i)), `${pattern} in ${JSON.stringify(r.issues)}`);
    assert.ok(!JSON.stringify(r.issues).includes('Secret') && !JSON.stringify(r.issues).includes('Hidden'), 'issues never quote the file');
  };
  bad((x) => ({ ...x, format: 'other' }), /"format"/);
  bad((x) => ({ ...x, template: { ...x.template, zone: 'Secret/Place' } }), /template\.zone/);
  bad((x) => ({ ...x, template: { ...x.template, personAliases: [] } }), /personAliases/);
  bad((x) => ((x.documents[0]!.entries[0]!.code = 'Secret'), x), /code must be one of/);
  bad((x) => ((x.documents[0]!.entries[0]!.date = '07/12/2026'), x), /date must be/);
  bad((x) => ((x.documents[0]!.file = '../../Secret.jpg'), x), /plain file name/);
  bad((x) => ({ ...x, otherNames: ['H'] }), /otherNames/);
  bad((x) => ({ ...x, documents: [] }), /documents/);
  assert.ok(!parseTruth('{ not json').ok);
});

test('ISS-062: the harness on a synthetic set in the owner\'s format: 0 wrong, no leaks, counts only by default (CI)', async (t) => {
  if (!(await needTools(t, 'chrome', 'wasm'))) return;
  const pdf = await available('pdfjs');
  const dir = mkdtempSync(join(tmpdir(), 'rota-acceptance-'));
  try {
    const truth = await writeSyntheticSet(dir, (await chrome())!, { pdf });
    const loaded = loadTruth(dir);
    assert.ok(loaded.ok, JSON.stringify(!loaded.ok && loaded.issues));
    const report = await runAcceptance(dir, loaded.value, { engine: 'wasm' });
    const text = formatReport(report);
    t.diagnostic(text.split('\n').slice(-2).join(' / '));
    assert.equal(report.documents.length, pdf ? 4 : 3);
    assert.deepEqual(report.documents.map((d) => d.error ?? 'read'), report.documents.map(() => 'read'));
    assert.equal(report.totals.wrongValues, 0);
    assert.equal(report.totals.leaks, 0);
    assert.ok(report.totals.exactRate >= 0.85, `exact ${report.totals.exactRate}`);
    assert.ok(report.pass, report.failed.join('; '));
    // Counts only: no colleague names, file names, dates or text read from the documents.
    const json = JSON.stringify(report);
    for (const s of [...(truth.otherNames ?? []), ...truth.documents.map((d) => d.file), ...truth.template.personAliases, '2026-', '2027-']) {
      assert.ok(!text.includes(s) && !json.includes(s), `the report must not contain ${s}`);
    }
    // The owner can ask for details and text on their own screen.
    const detailed = formatReport(await runAcceptance(dir, loaded.value, { engine: 'wasm', details: true, showText: true }));
    assert.match(detailed, /doc 1 2026-12-\d\d: /);
    // A wrong truth value is caught as a wrong value and fails the run.
    const tampered = structuredClone(loaded.value);
    tampered.expected[0]![0] = { ...tampered.expected[0]![0]!, start: '06:00' };
    const failing = await runAcceptance(dir, { ...tampered, truth: { ...tampered.truth, documents: [tampered.truth.documents[0]!] }, expected: [tampered.expected[0]!] }, { engine: 'wasm' });
    assert.ok(!failing.pass && failing.totals.wrongValues >= 1 && failing.failed.some((f) => /wrong value/.test(f)));
    // --delete-after removes every document and the truth file.
    assert.equal(deleteDocuments(dir, loaded.value), report.documents.length);
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});
