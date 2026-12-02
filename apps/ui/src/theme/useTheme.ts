import { useEffect, useLayoutEffect } from 'react';
import { useStore } from '../state/store';
import { useMediaQuery } from '../components/ui';
import { calendarPalette } from '../domain/colour';
import { THEMES, type ThemeName } from './tokens';
import { resolveTheme } from './preference';

export function useResolvedTheme(): ThemeName {
  const { state } = useStore();
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)');
  return resolveTheme(state.theme, systemDark);
}

/**
 * Applies theme, text size and live calendar colour variables to <html>. Calendar
 * colours are set through the CSSOM (style.setProperty), which a strict
 * `style-src 'self'` Content-Security-Policy allows.
 */
export function useApplyTheme(): ThemeName {
  const { state } = useStore();
  const theme = useResolvedTheme();
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.textSize = state.textSize;
    for (const cal of Object.values(state.calendars)) {
      const p = calendarPalette(cal.colour, THEMES[theme]);
      root.style.setProperty(`--cal-${cal.id}`, p.identity);
      root.style.setProperty(`--cal-${cal.id}-fill`, p.fill);
      root.style.setProperty(`--cal-${cal.id}-on`, p.onFill);
      root.style.setProperty(`--cal-${cal.id}-check`, p.check);
      root.style.setProperty(`--cal-${cal.id}-fg`, p.text);
      root.style.setProperty(`--cal-${cal.id}-card`, p.card);
    }
  }, [theme, state.textSize, state.calendars]);
  useEffect(() => {
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEMES[theme].canvas);
  }, [theme]);
  return theme;
}
