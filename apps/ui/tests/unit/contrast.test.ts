// WCAG 2.x contrast checks for the design tokens (docs/DESIGN.md: "Accessible
// contrast must be tested"). Thresholds: 4.5:1 for text, 3:1 for focus rings.
import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CALENDAR_SWATCHES, THEMES, type ThemeName } from '../../src/theme/tokens';
import { accessibleForeground, contrastRatio, mix, onColour } from '../../src/domain/colour';
import { DEFAULT_CALENDARS } from '../../src/data/demo';

const AA = 4.5;
const themes = Object.keys(THEMES) as ThemeName[];

test('contrast maths matches WCAG reference values', () => {
  assert.equal(Math.round(contrastRatio('#000000', '#FFFFFF') * 10) / 10, 21);
  assert.equal(Math.round(contrastRatio('#777777', '#FFFFFF') * 100) / 100, 4.48);
});

for (const name of themes) {
  const t = THEMES[name];

  test(`[${name}] body, muted and subtle text meet AA on canvas, panels and sunken areas`, () => {
    for (const bg of [t.canvas, t.panel, t.panelRaised, t.sunken]) {
      for (const [label, fg] of [['text', t.text], ['muted', t.muted], ['subtle', t.subtle]] as const) {
        const r = contrastRatio(fg, bg);
        assert.ok(r >= AA, `${label} ${fg} on ${bg} = ${r.toFixed(2)}`);
      }
    }
  });

  test(`[${name}] accent text, primary button and focus ring`, () => {
    for (const bg of [t.canvas, t.panel]) {
      assert.ok(contrastRatio(t.accentText, bg) >= AA, `accentText on ${bg}`);
      assert.ok(contrastRatio(t.focus, bg) >= 3, `focus on ${bg}`);
    }
    assert.ok(contrastRatio(t.onAccent, t.accent) >= AA, 'button label on accent');
  });

  test(`[${name}] status colours readable on their tinted badges`, () => {
    for (const [label, c] of [['danger', t.danger], ['warning', t.warning], ['success', t.success]] as const) {
      const badgeBg = mix(c, t.panel, 0.12);
      const r = contrastRatio(c, badgeBg);
      assert.ok(r >= AA, `${label} ${c} on ${badgeBg} = ${r.toFixed(2)}`);
    }
  });

  test(`[${name}] event pills: text on every default and offered calendar colour`, () => {
    const colours = [...Object.values(DEFAULT_CALENDARS).map((c) => c.colour), ...CALENDAR_SWATCHES];
    for (const c of colours) {
      const pillBg = mix(c, t.panel, t.pillMix / 100);
      const timed = contrastRatio(t.text, pillBg);
      assert.ok(timed >= AA, `timed pill text on ${c}: ${timed.toFixed(2)}`);
      const filled = contrastRatio(onColour(c), c);
      assert.ok(filled >= AA, `all-day pill text on ${c}: ${filled.toFixed(2)}`);
      const fg = accessibleForeground(c, t.panel);
      assert.ok(contrastRatio(fg, t.panel) >= AA, `accessible shade of ${c}`);
    }
  });
}

test('accessibleForeground keeps hue identity by only shifting lightness', () => {
  const fg = accessibleForeground('#32B99B', '#FFFFFF');
  assert.ok(contrastRatio(fg, '#FFFFFF') >= AA);
  assert.notEqual(fg, '#000000');
});
