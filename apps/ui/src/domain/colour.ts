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

export function isValidHex(value: string): boolean {
  return /^#[0-9a-f]{6}$/i.test(value.trim());
}
