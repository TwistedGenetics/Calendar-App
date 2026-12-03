// Third-party notices for what a SHELL adds around the UI bundle (the UI's own notices are
// Stream A's THIRD-PARTY-NOTICES.txt; the OCR parts have ocr/THIRD-PARTY-NOTICES.txt).
// Written into each package as SHELL-NOTICES.txt. Versions and licence names come from
// package-lock.json; the licence text is copied from node_modules where the package is
// installed (always in CI), otherwise the notice points to it.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const SHELL_NOTICES_FILE = 'SHELL-NOTICES.txt';

const PACKAGES = {
  mobile: [
    '@capacitor/core',
    '@capacitor/ios',
    '@capacitor/android',
    '@capacitor/camera',
    '@capacitor/filesystem',
    '@capacitor/local-notifications',
    '@capawesome/capacitor-file-picker',
    '@aparajita/capacitor-secure-storage',
    '@capacitor-mlkit/text-recognition',
  ],
  desktop: ['electron'],
} as const;

const EXTRA: Record<keyof typeof PACKAGES, string[]> = {
  mobile: [
    'Android only: Google ML Kit Text Recognition (through @capacitor-mlkit/text-recognition) is not open source.',
    'It is used under the Google ML Kit Terms of Service (https://developers.google.com/ml-kit/terms). Recognition runs',
    'on the phone; Google documents that ML Kit sends usage metrics to Google. It is not part of the iPhone app.',
  ],
  desktop: [
    'Electron bundles Chromium, Node.js and V8. Their licence texts are inside this app:',
    '  SYNC LIFE.app/Contents/Resources/LICENSE.electron.txt',
    '  SYNC LIFE.app/Contents/Resources/LICENSES.chromium.html',
  ],
};

async function licenceText(name: string): Promise<string | null> {
  for (const file of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license']) {
    try {
      return (await readFile(path.join(REPO, 'node_modules', name, file), 'utf8')).trim();
    } catch {
      // try the next name
    }
  }
  return null;
}

export async function buildShellNotices(shell: keyof typeof PACKAGES): Promise<string> {
  const lock = JSON.parse(await readFile(path.join(REPO, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version?: string; license?: string; resolved?: string }> };
  const out = [`SYNC LIFE: third-party software in the ${shell === 'mobile' ? 'iPhone and Android apps' : 'Mac app'} around the web bundle`, ''];
  for (const name of PACKAGES[shell]) {
    const entry = lock.packages[`node_modules/${name}`];
    if (!entry?.version || !entry.license) throw new Error(`No lockfile entry with a licence for ${name}`);
    out.push(`${name} ${entry.version} (${entry.license}), https://www.npmjs.com/package/${name}/v/${entry.version}`);
    const text = await licenceText(name);
    out.push(text ? text.replace(/^/gm, '    ') : `    Licence text: in the package (${entry.license}); not installed on the machine that made this build.`, '');
  }
  out.push(...EXTRA[shell], '');
  return out.join('\n');
}
