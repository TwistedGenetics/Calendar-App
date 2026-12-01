// Design tokens - single source of truth. Emitted as a static stylesheet at build
// time (scripts/build.mjs writes tokensToCss() into app.css; contract proposal
// platform-002) and checked for WCAG contrast by tests/unit/contrast.test.ts.
//
// Dark mode follows the owner's original mockup (docs/design/mockups); light mode
// is derived from it: same layout, components and calendar identities on an
// off-white canvas with white panels and slate text (docs/design/README.md).
// The canvas stays #101622 (DESIGN.md; the desktop bundle check asserts it); the
// mockup's #0F141B is indistinguishable at normal viewing.

export type ThemeName = 'dark' | 'light';

export interface ThemeTokens {
  canvas: string;
  /** Left navigation column. */
  sidebar: string;
  panel: string;
  panelRaised: string;
  sunken: string;
  border: string;
  borderStrong: string;
  /** Month grid rules. */
  gridLine: string;
  text: string;
  muted: string;
  subtle: string;
  /** Cyan fill for primary buttons, the active segment and the selected date. */
  accent: string;
  accentHover: string;
  /** Text and icons on an accent fill. */
  onAccent: string;
  /** Accent used as text or icon colour on canvas and panels. */
  accentText: string;
  focus: string;
  /** Active navigation pill and its label. */
  navActive: string;
  navActiveText: string;
  /** Track behind segmented controls. */
  segBg: string;
  danger: string;
  warning: string;
  success: string;
  titlebar: string;
  /** Suggested Together Time block (filled, white text). */
  together: string;
  onTogether: string;
  /** Highlighted Together Time slot (tinted surface, text colour `text`). */
  togetherSurface: string;
  togetherBorder: string;
  /** Teal text and icons for Together Time on panels. */
  togetherText: string;
  /** Availability strip segments and the text drawn on them. */
  availBoth: string;
  onAvailBoth: string;
  availOne: string;
  onAvailOne: string;
  availNone: string;
  onAvailNone: string;
  shadow: string;
  shadowLg: string;
  /** Percentage of a calendar's fill mixed into the panel for agenda card bodies. */
  cardTint: number;
  /** Text on agenda card bodies. */
  cardText: string;
  /** Muted text on agenda card bodies. */
  cardMuted: string;
}

export const THEMES: Record<ThemeName, ThemeTokens> = {
  dark: {
    canvas: '#101622',
    sidebar: '#1A1F2B',
    panel: '#131A24',
    panelRaised: '#1C2533',
    sunken: '#0C1119',
    border: '#262F3C',
    borderStrong: '#3A4658',
    gridLine: '#232C38',
    text: '#F3F6FA',
    muted: '#B4BFCC',
    subtle: '#9CA8B8',
    accent: '#19C8EA',
    accentHover: '#52D8F2',
    onAccent: '#04202A',
    accentText: '#3DD3F2',
    focus: '#52D8F2',
    navActive: '#174A6B',
    navActiveText: '#FFFFFF',
    segBg: '#1A2634',
    danger: '#F87171',
    warning: '#FBBF24',
    success: '#34D399',
    titlebar: '#1D222D',
    together: '#0B7A67',
    onTogether: '#FFFFFF',
    togetherSurface: '#0D3B41',
    togetherBorder: '#127077',
    togetherText: '#4BE2D2',
    availBoth: '#12C98C',
    onAvailBoth: '#03241A',
    availOne: '#9BBACC',
    onAvailOne: '#0B1A24',
    availNone: '#3F4B5C',
    onAvailNone: '#FFFFFF',
    shadow: '0 1px 2px rgba(0, 0, 0, 0.35), 0 4px 14px rgba(0, 0, 0, 0.22)',
    shadowLg: '0 18px 50px rgba(0, 0, 0, 0.55)',
    cardTint: 42,
    cardText: '#FFFFFF',
    cardMuted: '#E3E9F1',
  },
  light: {
    canvas: '#F3F5F9',
    sidebar: '#FFFFFF',
    panel: '#FFFFFF',
    panelRaised: '#F6F8FB',
    sunken: '#EDF1F6',
    border: '#D9E0E9',
    borderStrong: '#B9C4D2',
    gridLine: '#E0E6EE',
    text: '#0F172A',
    muted: '#455468',
    subtle: '#526173',
    accent: '#19C8EA',
    accentHover: '#0FB4D6',
    onAccent: '#04202A',
    accentText: '#086680',
    focus: '#0A7898',
    navActive: '#D5E9F8',
    navActiveText: '#0B3354',
    segBg: '#E6ECF3',
    danger: '#B42318',
    warning: '#A64B06',
    success: '#067647',
    titlebar: '#E7EBF1',
    together: '#0B7A67',
    onTogether: '#FFFFFF',
    togetherSurface: '#E1F5F1',
    togetherBorder: '#7FCDBF',
    togetherText: '#0A6656',
    availBoth: '#2BCB94',
    onAvailBoth: '#03241A',
    availOne: '#B9CDDB',
    onAvailOne: '#0B1A24',
    availNone: '#56667B',
    onAvailNone: '#FFFFFF',
    shadow: '0 1px 2px rgba(15, 23, 42, 0.06), 0 4px 14px rgba(15, 23, 42, 0.06)',
    shadowLg: '0 18px 50px rgba(15, 23, 42, 0.18)',
    cardTint: 14,
    cardText: '#0F172A',
    cardMuted: '#334155',
  },
};

/**
 * The rota review list sits on a light surface in BOTH themes, as in the mockup
 * (mobile "Review Shifts"), so these values do not change with the theme.
 */
export const REVIEW = {
  surface: '#FFFFFF',
  canvas: '#F2F5F9',
  rule: '#E3E7ED',
  text: '#111827',
  muted: '#4B5563',
  check: '#15803D',
  checkbox: '#1F6FEB',
  onCheckbox: '#FFFFFF',
  warnRow: '#FDF0D9',
  warnCard: '#FDEBC8',
  warnText: '#3A2807',
  warnIcon: '#B45309',
  issueRow: '#FDECEC',
  issueText: '#9B1C1C',
  secondary: '#E2EBF6',
  secondaryText: '#174A86',
} as const;

const kebab = (s: string) => s.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
const value = (k: string, v: string | number) => (k === 'cardTint' ? `${v}%` : String(v));

/** The static token stylesheet (written into app.css at build time). */
export function tokensToCss(): string {
  const review = Object.entries(REVIEW)
    .map(([k, v]) => `  --rv-${kebab(k)}: ${v};`)
    .join('\n');
  const themes = (Object.keys(THEMES) as ThemeName[]).map((name) => {
    const t = THEMES[name];
    const vars = Object.entries(t)
      .map(([k, v]) => `  --${kebab(k)}: ${value(k, v)};`)
      .join('\n');
    return `:root[data-theme='${name}'] {\n  color-scheme: ${name};\n${vars}\n}`;
  });
  return [`:root {\n${review}\n}`, ...themes].join('\n');
}

/** Curated swatches offered for calendar colour customisation (fills are derived for AA). */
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
