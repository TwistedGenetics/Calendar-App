import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error no declaration file for the .mjs tool
import * as report from '../tooling/dependency-report.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const tool = report as {
  ACCEPTED: RegExp;
  SHIPS: Record<string, string>;
  productionDependencies(): Promise<{ name: string; version: string; licence: string }[]>;
  dependencyTable(deps: { name: string; version: string; licence: string }[]): string;
};

test('every production dependency in the lockfile is classified and under an accepted licence', async () => {
  const deps = await tool.productionDependencies();
  assert.ok(deps.length >= 10);
  assert.deepEqual(deps.filter((d) => !tool.SHIPS[d.name]).map((d) => d.name), [], 'say where a new production dependency ships before it does');
  assert.deepEqual(deps.filter((d) => !tool.ACCEPTED.test(d.licence)).map((d) => `${d.name} (${d.licence})`), [], 'licence needs the lead\'s review');
  for (const copyleft of ['GPL-3.0', 'AGPL-3.0-only', 'LGPL-2.1', 'UNKNOWN', 'SEE LICENSE IN LICENSE', 'CC-BY-NC-4.0']) assert.equal(tool.ACCEPTED.test(copyleft), false, copyleft);
});

test('docs/platform/DEPENDENCIES.md lists exactly the lockfile\'s production dependencies', async () => {
  const doc = await readFile(path.join(repo, 'docs/platform/DEPENDENCIES.md'), 'utf8');
  const table = /<!-- generated:begin -->\n([\s\S]*?)\n<!-- generated:end -->/.exec(doc)?.[1];
  assert.equal(table, tool.dependencyTable(await tool.productionDependencies()), 'run: node packages/platform/tooling/dependency-report.mjs');
});
