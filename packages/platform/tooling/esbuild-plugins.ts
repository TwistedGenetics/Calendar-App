// esbuild plugins shared by the shell builds (Node, build time only).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'esbuild';

const PACKAGES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
/** Workspace packages whose modules only define functions, constants and schemas. */
const SIDE_EFFECT_FREE: readonly { specifier: string; dir: string }[] = [
  { specifier: '@synclife/rota-import', dir: path.join(PACKAGES, 'rota-import', 'src') + path.sep },
  { specifier: '@synclife/contracts', dir: path.join(PACKAGES, 'contracts', 'src') + path.sep },
];

/**
 * Bundles that never run the WebAssembly OCR engine (desktop main and preload, the
 * mobile native-ocr.js) still import @synclife/platform, whose index reaches
 * @synclife/rota-import for the renderer's engine, and @synclife/contracts, whose index
 * builds its zod schemas at load. Neither package is marked side-effect free (rota-import's
 * worker entry starts itself when loaded inside a worker), so esbuild would keep most of
 * both. This marks their modules side-effect free so only what a bundle uses is kept.
 */
export function sideEffectFreeWorkspacePackages(): Plugin {
  return {
    name: 'synclife-side-effect-free-workspace-packages',
    setup(build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        if ((args.pluginData as { synclifeInner?: boolean } | undefined)?.synclifeInner) return undefined;
        const from = SIDE_EFFECT_FREE.find((p) => args.path === p.specifier || args.path.startsWith(`${p.specifier}/`) || args.importer.startsWith(p.dir));
        if (!from) return undefined;
        const r = await build.resolve(args.path, { kind: args.kind, importer: args.importer, resolveDir: args.resolveDir, pluginData: { synclifeInner: true } });
        if (r.errors.length) return { errors: r.errors };
        return SIDE_EFFECT_FREE.some((p) => r.path.startsWith(p.dir)) ? { path: r.path, sideEffects: false } : undefined;
      });
    },
  };
}
