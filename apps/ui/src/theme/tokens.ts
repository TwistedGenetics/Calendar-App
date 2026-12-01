// Design tokens - single source of truth. Injected as CSS custom properties at
// start-up and checked for WCAG contrast by tests/unit/contrast.test.ts.
// Dark palette values come from docs/DESIGN.md; light mode follows its brief
// (neutral off-white canvas, white panels, slate text, muted borders).

export type ThemeName = 'dark' | 'light';

export interface ThemeTokens {
  canvas: string;
  panel: string;
  panelRaised: string;
  sunken: string;
  border: string;
  borderStrong: string;
  text: string;
  muted: string;
  subtle: string;
  accent: string;
  /** Accent used as text/icon colour on canvas or panels. */
  accentText: string;
  /** Text placed on an accent-filled surface (primary buttons). */
  onAccent: string;
  focus: string;
  danger: string;
  warning: string;
  success: string;
  titlebar: string;
  shadow: string;
  shadowLg: string;
  /** Percentage of calendar colour mixed into panel for event pill backgrounds. */
  pillMix: number;
}

export const THEMES: Record<ThemeName, ThemeTokens> = {
  dark: {
    canvas: '#101622',
    panel: '#192131',
    panelRaised: '#202A3B',
    sunken: '#0D121C',
    border: '#2B3545',
    borderStrong: '#3B4759',
    text: '#F1F5F9',
    muted: '#AAB6C5',
    subtle: '#8F9CAE',
    accent: '#16D9CE',
    accentText: '#16D9CE',
    onAccent: '#042321',
    focus: '#16D9CE',
    danger: '#F87171',
    warning: '#FBBF24',
    success: '#34D399',
    titlebar: '#0D121C',
    shadow: '0 1px 2px rgba(0, 0, 0, 0.35), 0 4px 14px rgba(0, 0, 0, 0.22)',
    shadowLg: '0 18px 50px rgba(0, 0, 0, 0.55)',
    pillMix: 24,
  },
  light: {
    canvas: '#F3F5F9',
    panel: '#FFFFFF',
    panelRaised: '#F7F9FC',
    sunken: '#EBEFF5',
    border: '#DEE3EB',
    borderStrong: '#C5CDD9',
    text: '#0F172A',
    muted: '#475467',
    subtle: '#5F6B7C',
    accent: '#16D9CE',
    accentText: '#0A746D',
    onAccent: '#042321',
    focus: '#0A857D',
    danger: '#B42318',
    warning: '#B54708',
    success: '#067647',
    titlebar: '#E9EDF3',
    shadow: '0 1px 2px rgba(15, 23, 42, 0.06), 0 4px 14px rgba(15, 23, 42, 0.06)',
    shadowLg: '0 18px 50px rgba(15, 23, 42, 0.18)',
    pillMix: 16,
  },
};

const kebab = (s: string) => s.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

export function tokensToCss(): string {
  return (Object.keys(THEMES) as ThemeName[])
    .map((name) => {
      const t = THEMES[name];
      const vars = Object.entries(t)
        .map(([k, v]) => `  --${kebab(k)}: ${k === 'pillMix' ? `${v}%` : v};`)
        .join('\n');
      return `:root[data-theme='${name}'] {\n  color-scheme: ${name};\n${vars}\n}`;
    })
    .join('\n');
}

/** Curated, contrast-checked swatches offered for calendar colour customisation. */
export const CALENDAR_SWATCHES = [
  '#4389EE',
  '#A16CE5',
  '#32B99B',
  '#16D9CE',
  '#E5484D',
  '#F76B15',
  '#E2A336',
  '#7CB342',
  '#EC5FA1',
  '#6E7BF2',
  '#3EA6D8',
  '#8D98A8',
] as const;
