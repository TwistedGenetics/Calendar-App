// Build-time (Node only) access to the approved UI sources: the design tokens
// (Day and Night canvas colours) and the <AppIcon> glyph. Both are bundled from
// apps/ui with esbuild and evaluated in memory, so the PWA follows the approved
// design instead of copying values that could drift.
import * as esbuild from 'esbuild';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateThemeColors, type ThemeColors } from './theme-color';

export const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const UI_ROOT = path.resolve(WEB_ROOT, '../ui');

async function evaluate(contents: string, resolveDir: string): Promise<Record<string, unknown>> {
  const out = await esbuild.build({
    stdin: { contents, resolveDir, loader: 'tsx', sourcefile: 'synclife-ui-source.tsx' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    write: false,
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"' },
    // react-dom/server is CommonJS and requires Node built-ins; give the ESM bundle a require().
    banner: { js: "import { createRequire as __synclifeCreateRequire } from 'node:module'; const require = __synclifeCreateRequire(process.cwd() + '/');" },
  });
  const code = out.outputFiles[0]?.text ?? '';
  return (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)) as Record<string, unknown>;
}

/** Day (light) and Night (dark) canvas colours from apps/ui/src/theme/tokens.ts. */
export async function loadUiThemeColors(uiRoot = UI_ROOT): Promise<ThemeColors> {
  const mod = await evaluate("export { THEMES } from './theme/tokens';", path.join(uiRoot, 'src'));
  const themes = mod.THEMES as Record<'light' | 'dark', { canvas?: unknown }> | undefined;
  const light = themes?.light?.canvas;
  const dark = themes?.dark?.canvas;
  if (typeof light !== 'string' || typeof dark !== 'string') throw new Error('THEMES.light/dark.canvas not found in apps/ui tokens');
  return validateThemeColors({ light, dark });
}

/** The approved app icon as SVG markup, rendered from the UI's own <AppIcon> component. */
export async function renderApprovedAppIcon(uiRoot = UI_ROOT): Promise<string> {
  const mod = await evaluate(
    [
      "import { renderToStaticMarkup } from 'react-dom/server';",
      "import { AppIcon } from './components/ui';",
      'export const markup = renderToStaticMarkup(<AppIcon />);',
    ].join('\n'),
    path.join(uiRoot, 'src'),
  );
  if (typeof mod.markup !== 'string') throw new Error('AppIcon did not render');
  return mod.markup;
}

export const sha256Hex = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');
