// Production npm dependencies from package-lock.json, as the Markdown table in
// docs/platform/DEPENDENCIES.md (packages/platform/tests/dependencies.test.ts keeps the
// two in step). Plain Node:  node packages/platform/tooling/dependency-report.mjs
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** Licences accepted without review (owner's condition, 3 Dec 2026): permissive or weak file-level copyleft. */
export const ACCEPTED = /^(MIT|ISC|0BSD|BSD-2-Clause|BSD-3-Clause|Apache-2\.0|OFL-1\.1|MPL-2\.0|BlueOak-1\.0\.0|Unlicense|CC0-1\.0)$/;

/** Where each production package ends up. Anything not listed here fails the test: decide before it ships. */
export const SHIPS = {
  react: 'UI bundle (app.js) in all four packages',
  'react-dom': 'UI bundle (app.js) in all four packages',
  scheduler: 'UI bundle (app.js), with react-dom',
  'react-icons': 'UI bundle (app.js): only the Lucide icons used (react-icons/lu; Lucide is ISC)',
  zod: 'UI bundle (app.js), through @synclife/contracts; also the sync server',
  '@capacitor/core': 'Not bundled today (the phone shell calls the native bridge directly); JavaScript side of the plugins',
  '@capacitor/ios': 'iPhone app: native Capacitor runtime (Swift package)',
  '@capacitor/android': 'Android app: native Capacitor runtime',
  '@capacitor/camera': 'iPhone and Android apps: native plugin',
  '@capacitor/filesystem': 'iPhone and Android apps: native plugin (scratch copy for native OCR)',
  '@capacitor/local-notifications': 'iPhone and Android apps: native plugin',
  '@capawesome/capacitor-file-picker': 'iPhone and Android apps: native plugin',
  '@aparajita/capacitor-secure-storage': 'iPhone and Android apps: native plugin (Keychain / Keystore)',
  '@capacitor-mlkit/text-recognition': 'Android app only: native plugin; pulls in Google ML Kit (see below). Left out of the iPhone app (no Swift package)',
  '@capacitor/synapse': 'Dependency of @capacitor/filesystem (JavaScript only; not bundled today)',
  '@capacitor/app': 'Dependency of the secure-storage plugin\'s JavaScript; not a dependency of the phone app, so cap sync does not link it (6 plugins found in run 46902191639) and nothing bundles it',
  '@capacitor/keyboard': 'Dependency of the secure-storage plugin\'s JavaScript; not a dependency of the phone app, so cap sync does not link it (6 plugins found in run 46902191639) and nothing bundles it',
  tslib: 'Dependency of @capacitor/core JavaScript (not bundled today)',
};

export async function productionDependencies(lockPath = path.join(repo, 'package-lock.json')) {
  const lock = JSON.parse(await readFile(lockPath, 'utf8'));
  return Object.entries(lock.packages)
    .filter(([p, e]) => p.startsWith('node_modules/') && !e.dev && !e.link && !p.startsWith('node_modules/@synclife/'))
    .map(([p, e]) => ({ name: p.slice('node_modules/'.length), version: e.version, licence: e.license ?? 'UNKNOWN' }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function dependencyTable(deps) {
  return [
    '| Package | Version | Licence | Where it ships | Review |',
    '| --- | --- | --- | --- | --- |',
    ...deps.map((d) => `| \`${d.name}\` | ${d.version} | ${d.licence} | ${SHIPS[d.name] ?? '**NOT CLASSIFIED**'} | ${ACCEPTED.test(d.licence) ? 'ok' : '**REVIEW**'} |`),
  ].join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(`${dependencyTable(await productionDependencies())}\n`);
}
