// Web app manifest. URLs are relative so the app also works from a sub-path
// (for example https://example.org/synclife/). One theme/background colour is
// allowed here; the Night canvas is used so a dark splash never flashes white,
// and index.html carries Day and Night theme-color tags for the browser chrome.
import type { ThemeColors } from './theme-color';

export interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose: 'any' | 'maskable';
}

export interface WebAppManifest {
  id: string;
  name: string;
  short_name: string;
  description: string;
  lang: string;
  dir: 'ltr';
  start_url: string;
  scope: string;
  display: 'standalone';
  orientation: 'any';
  background_color: string;
  theme_color: string;
  categories: string[];
  icons: ManifestIcon[];
}

export const APP_NAME = 'SYNC LIFE';

export const MANIFEST_ICONS: readonly ManifestIcon[] = [
  { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
  { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  { src: 'icons/icon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
  { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  { src: 'icons/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
];

export function createWebManifest(colors: ThemeColors): WebAppManifest {
  return {
    id: './',
    name: APP_NAME,
    short_name: APP_NAME,
    description: 'Shared household calendar for two people: work rotas, family plans and Together Time.',
    lang: 'en-GB',
    dir: 'ltr',
    start_url: './',
    scope: './',
    display: 'standalone',
    orientation: 'any',
    background_color: colors.dark,
    theme_color: colors.dark,
    categories: ['productivity', 'lifestyle'],
    icons: MANIFEST_ICONS.map((icon) => ({ ...icon })),
  };
}
