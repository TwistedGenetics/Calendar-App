import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { declaredFontFamilies, isFontFile, listUiBundleFiles } from '../tooling/ui-bundle';
import { buildShellNotices } from '../tooling/shell-notices';
import { fontProblems, fontRequests } from '../tooling/shell-ocr-checks';

test('the shells take top-level files and one fonts/ folder of .otf, .woff2 and .txt files; anything else stops the build', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'synclife-ui-bundle-'));
  try {
    await mkdir(path.join(dir, 'fonts'));
    for (const f of ['index.html', 'app.js', 'app.css', 'app.js.map', '.DS_Store', 'OFL.txt', 'THIRD-PARTY-NOTICES.txt', 'fonts/Inter-Regular.woff2', 'fonts/Inter-Bold.otf', 'fonts/OFL.txt']) await writeFile(path.join(dir, f), 'x');
    assert.deepEqual(await listUiBundleFiles(dir), ['OFL.txt', 'THIRD-PARTY-NOTICES.txt', 'app.css', 'app.js', 'fonts/Inter-Bold.otf', 'fonts/Inter-Regular.woff2', 'fonts/OFL.txt']);
    await writeFile(path.join(dir, 'fonts/evil.js'), 'x');
    await assert.rejects(listUiBundleFiles(dir), /fonts folder: evil\.js/);
    await rm(path.join(dir, 'fonts/evil.js'));
    await mkdir(path.join(dir, 'fonts/nested.woff2'));
    await assert.rejects(listUiBundleFiles(dir), /fonts folder/);
    await rm(path.join(dir, 'fonts/nested.woff2'), { recursive: true });
    await mkdir(path.join(dir, 'assets'));
    await assert.rejects(listUiBundleFiles(dir), /Unexpected directory in the UI bundle: assets/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('font families come from @font-face rules that name a file', () => {
  const css = `a{font-family:Inter}@font-face{font-family:"Inter";src:url(./fonts/a.woff2) format("woff2")}@font-face{font-family:'Inter Display';src:url(fonts/b.woff2)}@font-face{font-family:Local;src:local("Arial")}@font-face{font-family:Inter;font-weight:700;src:url(./fonts/c.woff2)}`;
  assert.deepEqual(declaredFontFamilies(css), ['Inter', 'Inter Display']);
  assert.deepEqual(declaredFontFamilies('body{font-family:Inter, sans-serif}'), []);
});

test('font check: every declared family loads, every font request is same-origin, another origin is refused by font-src', () => {
  const APP = 'https://localhost';
  const ok = { loaded: { Inter: true }, foreign: 'refused (font-src)' };
  assert.deepEqual(fontProblems(ok, ['Inter'], ['fonts/Inter.woff2'], APP, [`${APP}/fonts/Inter.woff2`]), []);
  assert.deepEqual(fontProblems({ loaded: {}, foreign: 'refused (font-src)' }, [], [], APP, []), [], 'a bundle without fonts is fine, and still refuses foreign fonts');
  assert.match(fontProblems({ loaded: { Inter: false }, foreign: 'refused (font-src)' }, ['Inter'], ['fonts/Inter.woff2'], APP, [`${APP}/fonts/Inter.woff2`]).join(';'), /"Inter" did not load/);
  assert.match(fontProblems(ok, ['Inter'], ['fonts/Inter.woff2'], APP, ['https://fonts.example.test/Inter.woff2']).join(';'), /font fetched from https:\/\/fonts\.example\.test/);
  assert.match(fontProblems(ok, ['Inter'], ['fonts/Inter.woff2'], APP, []).join(';'), /no font file was requested/);
  assert.match(fontProblems({ loaded: { Inter: true }, foreign: 'LOADED' }, ['Inter'], ['fonts/Inter.woff2'], APP, [`${APP}/fonts/Inter.woff2`]).join(';'), /not refused by font-src/);
  assert.match(fontProblems({ loaded: {}, foreign: 'refused (font-src)' }, [], ['fonts/Inter.woff2'], APP, []).join(';'), /declares no @font-face/);
  assert.deepEqual(fontRequests(['https://localhost/app.js', 'https://localhost/fonts/a.woff2', 'http://localhost:9/font.woff2'], 'http://localhost:9'), ['https://localhost/fonts/a.woff2']);
});

test('OpenType and WOFF2 are fonts; nothing else is', () => {
  assert.deepEqual(['fonts/Inter-Bold.otf', 'a.woff2', 'fonts/OFL.txt', 'x.ttf', 'x.otf.js', 'app.js'].filter(isFontFile), ['fonts/Inter-Bold.otf', 'a.woff2']);
  assert.deepEqual(declaredFontFamilies(`@font-face{font-family:'Inter';src:url(./fonts/Inter-Regular.otf) format('opentype')}`), ['Inter']);
});

test('shell notices name every native part with its locked version and licence, ML Kit terms and where Electron keeps its licences', async () => {
  const mobile = await buildShellNotices('mobile');
  for (const line of ['@capacitor/ios 8.6.3 (MIT)', '@capacitor/android 8.6.3 (MIT)', '@aparajita/capacitor-secure-storage 8.0.1 (MIT)', '@capacitor-mlkit/text-recognition 8.2.2 (Apache-2.0)', 'Google ML Kit Terms of Service', 'usage metrics']) assert.ok(mobile.includes(line), line);
  const desktop = await buildShellNotices('desktop');
  for (const line of ['electron 45.5.0 (MIT)', 'Contents/Resources/LICENSE.electron.txt', 'Contents/Resources/LICENSES.chromium.html']) assert.ok(desktop.includes(line), line);
});
