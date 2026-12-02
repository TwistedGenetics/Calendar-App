// ISS-062 acceptance harness, command line (local only; see docs/rota-import/ACCEPTANCE.md).
// Usage (repository root):
//   node --import tsx packages/rota-import/acceptance/run.ts [--dir <folder>] [--engine wasm|cli]
//        [--target 0.85] [--details] [--show-text] [--json <file>] [--delete-after]
//   node --import tsx packages/rota-import/acceptance/run.ts --synthetic <folder>   # write a synthetic set to try it
// Default folder: packages/rota-import/acceptance/private (git-ignored). Exit code 0 = pass, 1 = fail, 2 = not run.
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome } from '../bench/environment';
import { deleteDocuments, formatReport, loadTruth, runAcceptance, trackedByGit } from './harness';
import { writeSyntheticSet } from './synthetic';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const flag = (name: string) => process.argv.includes(`--${name}`);

async function main(): Promise<number> {
  const synthetic = arg('synthetic');
  if (synthetic) {
    const browser = await launchChrome();
    if (!browser) {
      console.error('Chrome is needed to render the synthetic set (SYNCLIFE_CHROME).');
      return 2;
    }
    try {
      await writeSyntheticSet(resolve(synthetic), browser, { pdf: true });
    } finally {
      await browser.close();
    }
    console.log(`Synthetic set written. Run: node --import tsx packages/rota-import/acceptance/run.ts --dir ${synthetic}`);
    return 0;
  }
  const dir = resolve(arg('dir') ?? join(here, 'private'));
  const truth = loadTruth(dir);
  if (!truth.ok) {
    console.error(`Not run:\n- ${truth.issues.join('\n- ')}`);
    return 2;
  }
  const engine = arg('engine') === 'cli' ? 'cli' : 'wasm';
  const target = arg('target') !== undefined ? Number(arg('target')) : undefined;
  if (target !== undefined && !(target > 0 && target <= 1)) {
    console.error('--target is a share between 0 and 1, e.g. 0.85.');
    return 2;
  }
  const report = await runAcceptance(dir, truth.value, { engine, ...(target !== undefined ? { target } : {}), details: flag('details'), showText: flag('show-text') });
  console.log(formatReport(report));
  const json = arg('json');
  if (json) {
    if (trackedByGit(resolve(json))) console.error(`Not written: ${json} is in a folder git does not ignore.`);
    else writeFileSync(resolve(json), JSON.stringify(report, null, 2));
  }
  if (flag('delete-after')) console.log(`Deleted ${deleteDocuments(dir, truth.value)} document(s) and ${'truth.json'}.`);
  else console.log('Reminder: delete the documents and truth.json when you are done (or run again with --delete-after).');
  return report.pass ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  () => {
    console.error('The harness failed.');
    process.exit(2);
  },
);
