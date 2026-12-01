import { useEffect, useLayoutEffect } from 'react';
import { useStore } from '../state/store';
import { useMediaQuery } from '../components/ui';
import { accessibleForeground, onColour } from '../domain/colour';
import { THEMES, type ThemeName } from './tokens';

export function useResolvedTheme(): ThemeName {
  const { state } = useStore();
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)');
  return state.theme === 'system' ? (systemDark ? 'dark' : 'light') : state.theme;
}

/** Applies theme, text size and live calendar colour variables to <html>. */
export function useApplyTheme(): ThemeName {
  const { state } = useStore();
  const theme = useResolvedTheme();
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.textSize = state.textSize;
    const panel = THEMES[theme].panel;
    for (const cal of Object.values(state.calendars)) {
      root.style.setProperty(`--cal-${cal.id}`, cal.colour);
      root.style.setProperty(`--cal-${cal.id}-on`, onColour(cal.colour));
      root.style.setProperty(`--cal-${cal.id}-fg`, accessibleForeground(cal.colour, panel));
    }
  }, [theme, state.textSize, state.calendars]);
  useEffect(() => {
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEMES[theme].canvas);
  }, [theme]);
  return theme;
}
