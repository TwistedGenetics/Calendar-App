// App icons composed from the APPROVED app icon: the UI's <AppIcon> glyph
// (apps/ui/src/components/ui.tsx, rendered to SVG markup at build time), never
// a redrawn copy. Pure string functions; scripts/generate-icons.ts rasterises
// them with sharp and records checksums in icons/ICONS.json.

export interface IconSpec {
  file: string;
  size: number;
  /** Fraction of the icon the 48 x 48 glyph box occupies. */
  glyphScale: number;
  /** Opaque Night-canvas background (maskable and Apple icons must be opaque). */
  opaque: boolean;
}

export const ICON_SPECS: readonly IconSpec[] = [
  // "any": the glyph is itself a rounded tile, so it stands alone on transparency.
  { file: 'icon-192.png', size: 192, glyphScale: 0.88, opaque: false },
  { file: 'icon-512.png', size: 512, glyphScale: 0.88, opaque: false },
  // "maskable": full-bleed canvas; the glyph stays inside the 80% safe-zone circle
  // (glyph content is ~88% of its box, so 0.62 keeps its corners within radius 0.4).
  { file: 'icon-maskable-192.png', size: 192, glyphScale: 0.62, opaque: true },
  { file: 'icon-maskable-512.png', size: 512, glyphScale: 0.62, opaque: true },
  // iOS home screen: opaque square, iOS applies its own rounded mask.
  { file: 'apple-touch-icon.png', size: 180, glyphScale: 0.78, opaque: true },
  { file: 'favicon-32.png', size: 32, glyphScale: 1, opaque: false },
];

export const SVG_ICON_FILE = 'icon.svg';
export const SVG_ICON_SCALE = 0.88;

/** Inner markup of the rendered <AppIcon> (must be the 48 x 48 viewBox glyph). */
export function glyphInnerMarkup(rendered: string): string {
  const m = /^<svg\b([^>]*)>([\s\S]*)<\/svg>$/.exec(rendered.trim());
  if (!m || !/viewBox="0 0 48 48"/.test(m[1] ?? '')) throw new Error('Unexpected AppIcon markup (expected a 48 x 48 viewBox <svg>)');
  const inner = m[2] ?? '';
  if (/<(script|foreignObject|image)\b|\son[a-z]+=|href=/i.test(inner)) throw new Error('AppIcon markup contains disallowed content');
  return inner;
}

const fmt = (n: number) => Number(n.toFixed(3)).toString();

/** A standalone SVG document of the given pixel size with the glyph centred. */
export function composeIconSvg(rendered: string, size: number, glyphScale: number, background: string | null): string {
  if (!(size > 0) || !(glyphScale > 0 && glyphScale <= 1)) throw new Error('Invalid icon geometry');
  if (background !== null && !/^#[0-9A-Fa-f]{6}$/.test(background)) throw new Error('Invalid background colour');
  const inner = glyphInnerMarkup(rendered);
  const box = size * glyphScale;
  const offset = (size - box) / 2;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">`,
    background ? `<rect width="${size}" height="${size}" fill="${background}"/>` : '',
    `<svg x="${fmt(offset)}" y="${fmt(offset)}" width="${fmt(box)}" height="${fmt(box)}" viewBox="0 0 48 48">${inner}</svg>`,
    '</svg>',
  ].join('');
}

/** Width and height from a PNG's IHDR chunk (used by tests and the build check). */
export function pngSize(bytes: Uint8Array): { width: number; height: number } {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || !sig.every((b, i) => bytes[i] === b)) throw new Error('Not a PNG');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}
