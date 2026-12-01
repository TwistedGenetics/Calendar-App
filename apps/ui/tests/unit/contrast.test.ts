// WCAG 2.x contrast checks for the design tokens and every colour the UI derives
// from a calendar colour (docs/DESIGN.md: "Accessible contrast must be tested").
// Thresholds: 4.5:1 for text, 3:1 for focus rings and meaningful graphics (check
// marks, status icons). Each pairing below is one the stylesheets actually use.
import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CALENDAR_SWATCHES, REVIEW, THEMES, tokensToCss, type ThemeName } from '../../src/theme/tokens';
import { accessibleFill, accessibleForeground, calendarPalette, contrastRatio, mix, parseHex } from '../../src/domain/colour';
import { DEFAULT_CALENDARS } from '../../src/data/demo';

const AA = 4.5;
const GRAPHIC = 3;
const themes = Object.keys(THEMES) as ThemeName[];
const defaults = Object.values(DEFAULT_CALENDARS).map((c) => c.colour);
const offered = [...defaults, ...CALENDAR_SWATCHES];

const atLeast = (fg: string, bg: string, min: number, label: string) => {
  const r = contrastRatio(fg, bg);
  assert.ok(r >= min, `${label}: ${fg} on ${bg} = ${r.toFixed(2)} (needs ${min})`);
};

function hue(hex: string): number {
  const { r, g, b } = parseHex(hex)!;
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const d = max - Math.min(R, G, B);
  if (d === 0) return 0;
  const h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return (h * 60 + 360) % 360;
}

test('contrast maths matches WCAG reference values', () => {
  assert.equal(Math.round(contrastRatio('#000000', '#FFFFFF') * 10) / 10, 21);
  assert.equal(Math.round(contrastRatio('#777777', '#FFFFFF') * 100) / 100, 4.48);
});

test('the static token stylesheet defines both themes and the review surface', () => {
  const css = tokensToCss();
  assert.match(css, /:root\[data-theme='dark'\] \{[^}]*--canvas: #101622;/);
  assert.match(css, /:root\[data-theme='light'\] \{[^}]*--canvas: #F3F5F9;/);
  assert.match(css, /--rv-surface: #FFFFFF;/);
  assert.match(css, /--card-tint: 42%;/);
});

for (const name of themes) {
  const t = THEMES[name];
  const surfaces = { canvas: t.canvas, sidebar: t.sidebar, panel: t.panel, panelRaised: t.panelRaised, sunken: t.sunken, titlebar: t.titlebar };

  test(`[${name}] body, muted and subtle text meet AA on every surface`, () => {
    for (const [s, bg] of Object.entries(surfaces)) {
      atLeast(t.text, bg, AA, `text on ${s}`);
      atLeast(t.muted, bg, AA, `muted on ${s}`);
      atLeast(t.subtle, bg, AA, `subtle on ${s}`);
    }
    atLeast(t.text, t.segBg, AA, 'segment label on its track');
    atLeast(t.muted, t.segBg, AA, 'inactive segment label');
  });

  test(`[${name}] accent: cyan fills carry dark text; accent text and focus ring are visible`, () => {
    atLeast(t.onAccent, t.accent, AA, 'label on accent (New Event, active segment, selected date)');
    atLeast(t.onAccent, t.accentHover, AA, 'label on hovered accent');
    for (const [s, bg] of Object.entries(surfaces)) {
      atLeast(t.accentText, bg, AA, `accent text on ${s}`);
      atLeast(t.focus, bg, GRAPHIC, `focus ring on ${s}`);
    }
    atLeast(t.navActiveText, t.navActive, AA, 'active navigation pill');
    atLeast(t.focus, t.navActive, GRAPHIC, 'focus ring on the active pill');
  });

  test(`[${name}] status colours readable on their tinted badges`, () => {
    for (const [label, c] of [['danger', t.danger], ['warning', t.warning], ['success', t.success]] as const) {
      atLeast(c, mix(c, t.panel, 0.12), AA, `${label} badge`);
      atLeast(c, t.panel, AA, `${label} text on panel`);
    }
  });

  test(`[${name}] Together Time: filled block, highlighted slot and teal text`, () => {
    atLeast(t.onTogether, t.together, AA, 'text on the suggested Together Time block');
    atLeast(t.text, t.togetherSurface, AA, 'slot text');
    atLeast(t.muted, t.togetherSurface, AA, 'slot secondary text');
    atLeast(t.togetherText, t.togetherSurface, AA, 'slot icons and "Plan something" links');
    for (const bg of [t.panel, t.canvas, t.sidebar]) atLeast(t.togetherText, bg, AA, 'teal text');
    atLeast(t.togetherText, mix(t.togetherText, t.panel, 0.12), AA, 'teal on its tinted button');
  });

  test(`[${name}] availability strips: day labels on each segment`, () => {
    atLeast(t.onAvailBoth, t.availBoth, AA, 'both available');
    atLeast(t.onAvailOne, t.availOne, AA, 'one busy');
    atLeast(t.onAvailNone, t.availNone, AA, 'both busy');
  });

  test(`[${name}] calendar colours: filled blocks, checkboxes, text and agenda cards`, () => {
    for (const c of offered) {
      const p = calendarPalette(c, t);
      atLeast(p.onFill, p.fill, AA, `white text on the ${c} fill`);
      atLeast(p.check, p.identity, GRAPHIC, `check mark on the ${c} checkbox`);
      atLeast(p.text, t.panel, AA, `${c} as text`);
      atLeast(t.cardText, p.card, AA, `agenda card text (${c})`);
      atLeast(t.cardMuted, p.card, AA, `agenda card time (${c})`);
    }
  });
}

test('fills keep each calendar’s identity: same hue family, only shade changes', () => {
  for (const c of offered) {
    const fill = accessibleFill(c);
    const delta = Math.abs(((hue(fill) - hue(c) + 540) % 360) - 180);
    assert.ok(delta <= 8, `${c} -> ${fill} hue moved ${delta.toFixed(1)}°`);
  }
  // The three defaults, as shipped (mockup: deep blue, purple and green blocks).
  assert.deepEqual(defaults.map((c) => accessibleFill(c)), ['#0866EE', '#8C43EA', '#187C66']);
});

test('the rota review list (light surface in both themes)', () => {
  const r = REVIEW;
  for (const bg of [r.surface, r.canvas, r.warnRow]) {
    atLeast(r.text, bg, AA, 'review text');
    atLeast(r.muted, bg, AA, 'review secondary text');
  }
  atLeast(r.warnText, r.warnCard, AA, 'uncertain-time card');
  atLeast(r.warnText, r.warnRow, AA, 'uncertain row');
  atLeast(r.warnIcon, r.warnRow, GRAPHIC, 'warning icon on the uncertain row');
  atLeast(r.warnIcon, r.warnCard, GRAPHIC, 'warning icon on the card');
  atLeast(r.check, r.surface, GRAPHIC, 'green check');
  atLeast(r.onCheckbox, r.checkbox, AA, 'checkbox tick');
  atLeast(r.checkbox, r.surface, GRAPHIC, 'checkbox against the list');
  atLeast(r.secondaryText, r.secondary, AA, 'Edit Time button');
  atLeast(r.issueText, r.issueRow, AA, 'row that needs an answer');
  atLeast(r.issueText, r.surface, AA, 'issue text on the list');
  for (const t of Object.values(THEMES)) atLeast(t.onAccent, t.accent, AA, 'Import N Shifts');
});

test('accessibleForeground keeps hue identity by only shifting lightness', () => {
  const fg = accessibleForeground('#32B99B', '#FFFFFF');
  assert.ok(contrastRatio(fg, '#FFFFFF') >= AA);
  assert.notEqual(fg, '#000000');
});
