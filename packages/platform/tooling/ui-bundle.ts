// What the shells take from the built UI (apps/ui/dist), and a font fixture for the
// verifiers. The UI may ship self-hosted fonts (Inter, SIL OFL 1.1; owner authorisation of
// 3 Dec 2026) either next to app.css or in one `fonts/` folder, with the licence text:
//   fonts/*.otf, fonts/*.woff2, fonts/*.txt   (or the same files at the top level)
// Stream A ships Inter as subsetted OpenType (fonts/Inter-*.otf, format('opentype')) with
// fonts/OFL.txt, and THIRD-PARTY-NOTICES.txt at the top level.
// Anything else in a folder stops the build: extend the shells before shipping it.
import { cp, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const UI_FONTS_DIR = 'fonts';
const FONT_FOLDER_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(woff2|otf|txt)$/;

/** Relative paths (POSIX) of every UI file a shell copies; index.html is handled by each shell. */
export async function listUiBundleFiles(uiDist: string): Promise<string[]> {
  const out: string[] = [];
  for (const name of (await readdir(uiDist)).sort()) {
    if (name === 'index.html' || name.startsWith('.') || name.endsWith('.map')) continue;
    const info = await stat(path.join(uiDist, name));
    if (info.isFile()) {
      out.push(name);
    } else if (info.isDirectory() && name === UI_FONTS_DIR) {
      for (const file of (await readdir(path.join(uiDist, name))).sort()) {
        if (!FONT_FOLDER_FILE.test(file) || !(await stat(path.join(uiDist, name, file))).isFile()) {
          throw new Error(`Unexpected entry in the UI bundle's fonts folder: ${file} (only .otf or .woff2 fonts and .txt licence files)`);
        }
        out.push(`${name}/${file}`);
      }
    } else {
      throw new Error(`Unexpected directory in the UI bundle: ${name} (extend the shell builds first)`);
    }
  }
  return out;
}

export const isFontFile = (file: string) => /\.(woff2|otf)$/i.test(file);
/** Content types the shells serve fonts with. */
export const FONT_CONTENT_TYPES: Readonly<Record<string, string>> = Object.freeze({ '.woff2': 'font/woff2', '.otf': 'font/otf' });

/** Font families that app.css declares with a file of its own (@font-face ... url(...)). */
export function declaredFontFamilies(css: string): string[] {
  const families = new Set<string>();
  for (const block of css.match(/@font-face\s*\{[^}]*\}/g) ?? []) {
    if (!/url\(/.test(block)) continue;
    const family = /font-family\s*:\s*(?:"([^"]+)"|'([^']+)'|([^;}]+))/.exec(block);
    const name = (family?.[1] ?? family?.[2] ?? family?.[3] ?? '').trim();
    if (name) families.add(name);
  }
  return [...families];
}

export const FIXTURE_FONT_FAMILY = 'SyncLifeFontCheck';
/** An OFL font present on every machine that runs the verifiers (the baseline renderer's Inter). */
export const FIXTURE_FONT_SOURCE = process.env.SYNCLIFE_FIXTURE_FONT ?? '/usr/share/fonts/opentype/inter/Inter-Regular.otf';

/**
 * A copy of the UI bundle that ALSO ships a font the way the real one will: a file in
 * fonts/, the licence text beside it and an @font-face rule in app.css. The family name is
 * used by nothing, so the screens are unchanged; the verifiers ask the browser to load it.
 * OpenType, as the real bundle ships Inter.
 */
export async function makeUiBundleWithFont(uiDist: string, outDir: string): Promise<{ uiDist: string; fontFile: string; licenceFile: string }> {
  await cp(uiDist, outDir, { recursive: true });
  await mkdir(path.join(outDir, UI_FONTS_DIR), { recursive: true });
  const fontFile = `${UI_FONTS_DIR}/font-check.otf`;
  const licenceFile = `${UI_FONTS_DIR}/OFL.txt`;
  await writeFile(path.join(outDir, fontFile), await readFile(FIXTURE_FONT_SOURCE));
  await writeFile(path.join(outDir, licenceFile), 'Verifier fixture: stands in for the SIL Open Font License text shipped with the bundled fonts.\n');
  const css = await readFile(path.join(outDir, 'app.css'), 'utf8');
  await writeFile(path.join(outDir, 'app.css'), `${css}\n@font-face{font-family:'${FIXTURE_FONT_FAMILY}';src:url(./${fontFile}) format('opentype');font-display:swap}\n`);
  return { uiDist: outDir, fontFile, licenceFile };
}
