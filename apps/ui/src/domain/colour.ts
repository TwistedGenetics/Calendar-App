// Colour utilities: WCAG 2.x contrast and accessible foreground derivation.
// Used so custom calendar colours keep readable text in both themes.

export interface RGB {
  r: number;
  g: number;
  b: number;
}

export function parseHex(hex: string): RGB | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  let h = m[1]!;
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function toHex({ r, g, b }: RGB): string {
  const c = (v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`.toUpperCase();
}

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function luminance(c: RGB): number {
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

export function contrastRatio(a: string, b: string): number {
  const ca = parseHex(a);
  const cb = parseHex(b);
  if (!ca || !cb) return 1;
  const la = luminance(ca);
  const lb = luminance(cb);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** Linear sRGB mix, matching CSS `color-mix(in srgb, a p%, b)`. */
export function mix(a: string, b: string, weightA: number): string {
  const ca = parseHex(a);
  const cb = parseHex(b);
  if (!ca || !cb) return a;
  const w = Math.max(0, Math.min(1, weightA));
  return toHex({
    r: ca.r * w + cb.r * (1 - w),
    g: ca.g * w + cb.g * (1 - w),
    b: ca.b * w + cb.b * (1 - w),
  });
}

/**
 * Returns a shade of `colour` that reaches `target` contrast against `background`,
 * moving toward black on light backgrounds and toward white on dark ones.
 * The hue identity is kept; only lightness shifts.
 */
export function accessibleForeground(colour: string, background: string, target = 4.5): string {
  if (contrastRatio(colour, background) >= target) return toHex(parseHex(colour) ?? { r: 0, g: 0, b: 0 });
  const bg = parseHex(background);
  const towards = bg && luminance(bg) > 0.4 ? '#000000' : '#FFFFFF';
  for (let step = 0.04; step <= 1.0001; step += 0.04) {
    const candidate = mix(towards, colour, step);
    if (contrastRatio(candidate, background) >= target) return candidate;
  }
  return towards.toUpperCase();
}

/** Text colour (near-black or white) with the higher contrast on a filled background. */
export function onColour(fill: string): string {
  return contrastRatio('#0B1220', fill) >= contrastRatio('#FFFFFF', fill) ? '#0B1220' : '#FFFFFF';
}

/**
 * Check-mark colour for a checkbox filled with `fill`: white when it reaches the
 * 3:1 non-text contrast minimum (WCAG 1.4.11), as in the mockup, otherwise near-black.
 */
export function checkColour(fill: string): string {
  return contrastRatio('#FFFFFF', fill) >= 3 ? '#FFFFFF' : '#0B1220';
}

interface HSL {
  h: number;
  s: number;
  l: number;
}

function toHsl({ r, g, b }: RGB): HSL {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === R ? ((G - B) / d + (G < B ? 6 : 0)) / 6 : max === G ? ((B - R) / d + 2) / 6 : ((R - G) / d + 4) / 6;
  return { h, s, l };
}

function fromHsl({ h, s, l }: HSL): RGB {
  if (s === 0) return { r: l * 255, g: l * 255, b: l * 255 };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue = (t: number) => {
    const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return { r: hue(h + 1 / 3) * 255, g: hue(h) * 255, b: hue(h - 1 / 3) * 255 };
}

/** White text on calendar fills must reach this (WCAG AA 4.5:1, with a margin for rounding). */
export const FILL_TARGET = 5;

/**
 * The filled-block colour for a calendar (month blocks, Week/Day events, agenda
 * tiles). Same hue as the calendar's identity colour, slightly richer and darker
 * until white text reaches FILL_TARGET, as the mockup's deep blue/purple/green
 * blocks do. Used unchanged in both themes.
 */
export function accessibleFill(colour: string, target = FILL_TARGET): string {
  const rgb = parseHex(colour);
  if (!rgb) return '#3A4658';
  if (contrastRatio('#FFFFFF', toHex(rgb)) >= target) return toHex(rgb);
  const hsl = toHsl(rgb);
  const s = Math.min(1, hsl.s + 0.1);
  for (let l = hsl.l; l > 0; l -= 0.005) {
    const candidate = toHex(fromHsl({ h: hsl.h, s, l }));
    if (contrastRatio('#FFFFFF', candidate) >= target) return candidate;
  }
  return '#000000';
}

/** Every colour the UI derives from one calendar colour in one theme (all contrast-tested). */
export interface CalendarPalette {
  /** The calendar's identity colour: checkboxes, dots, list bars. */
  identity: string;
  /** Filled blocks with white text (>= 4.5:1, both themes). */
  fill: string;
  onFill: string;
  /** Check mark on an identity-coloured checkbox (>= 3:1). */
  check: string;
  /** The calendar colour as text on the theme's panel (>= 4.5:1). */
  text: string;
  /** Agenda card body: the fill mixed into the panel; text is the theme's cardText. */
  card: string;
}

export function calendarPalette(colour: string, theme: { panel: string; cardTint: number }): CalendarPalette {
  const identity = toHex(parseHex(colour) ?? { r: 67, g: 137, b: 238 });
  const fill = accessibleFill(identity);
  return {
    identity,
    fill,
    onFill: '#FFFFFF',
    check: checkColour(identity),
    text: accessibleForeground(identity, theme.panel),
    card: mix(fill, theme.panel, theme.cardTint / 100),
  };
}

export function isValidHex(value: string): boolean {
  return /^#[0-9a-f]{6}$/i.test(value.trim());
}
