// Keeps the browser/status-bar colour in step with the app's Day/Night theme.
// index.html carries two <meta name="theme-color"> tags (Day and Night, chosen by
// prefers-color-scheme before any script runs); once the UI sets
// <html data-theme="light|dark"> (including an in-app override of the system
// setting) both tags take that theme's canvas colour.

export interface ThemeColors {
  light: string;
  dark: string;
}

const HEX = /^#[0-9A-Fa-f]{6}$/;

export function validateThemeColors(colors: ThemeColors): ThemeColors {
  if (!HEX.test(colors.light) || !HEX.test(colors.dark)) throw new Error('Theme colours must be #RRGGBB');
  return { light: colors.light.toUpperCase(), dark: colors.dark.toUpperCase() };
}

/** The colour for a data-theme value; null for anything unexpected (leave the media-query defaults). */
export function themeColorFor(theme: string | undefined | null, colors: ThemeColors): string | null {
  if (theme === 'dark') return colors.dark;
  if (theme === 'light') return colors.light;
  return null;
}

/** Browser wiring: observe <html data-theme> and update every theme-color meta. */
export function syncThemeColor(doc: Document, colors: ThemeColors): void {
  const apply = () => {
    const color = themeColorFor(doc.documentElement.dataset.theme, colors);
    if (!color) return;
    for (const meta of doc.querySelectorAll('meta[name="theme-color"]')) {
      if (meta.getAttribute('content') !== color) meta.setAttribute('content', color);
    }
  };
  apply();
  new MutationObserver(apply).observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}
