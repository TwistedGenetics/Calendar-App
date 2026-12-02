// Theme preference: Day, Night or System (follows the operating system live).
// The choice belongs to this device, so it has its own storage key: signing out,
// switching account or resetting the demo never changes it. The approved palettes
// are the token sets `light` (Day) and `dark` (Night) in tokens.ts.
import type { ThemeName } from './tokens';

export type ThemePref = 'system' | 'day' | 'night';

export const THEME_PREFS: ThemePref[] = ['system', 'day', 'night'];
export const THEME_LABEL: Record<ThemePref, string> = { system: 'System', day: 'Day', night: 'Night' };
export const THEME_KEY = 'synclife.theme.v1';
/** Sprint 1 stored the theme inside the general preferences as 'light' | 'dark' | 'system'. */
const LEGACY_PREFS_KEY = 'synclife.prototype.prefs.v1';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function storage(): StorageLike | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

export function parseThemePref(value: unknown): ThemePref | null {
  if (value === 'system' || value === 'day' || value === 'night') return value;
  if (value === 'light') return 'day';
  if (value === 'dark') return 'night';
  return null;
}

export function readThemePref(store: StorageLike | undefined = storage()): ThemePref {
  try {
    const own = parseThemePref(store?.getItem(THEME_KEY));
    if (own) return own;
    const legacy = JSON.parse(store?.getItem(LEGACY_PREFS_KEY) ?? '{}') as { theme?: unknown };
    return parseThemePref(legacy.theme) ?? 'system';
  } catch {
    return 'system';
  }
}

export function writeThemePref(pref: ThemePref, store: StorageLike | undefined = storage()): void {
  try {
    store?.setItem(THEME_KEY, pref);
  } catch {
    /* storage unavailable: the choice lasts for this session */
  }
}

/** Day and Night map to the approved light and dark palettes; System follows the OS. */
export function resolveTheme(pref: ThemePref, systemDark: boolean): ThemeName {
  if (pref === 'day') return 'light';
  if (pref === 'night') return 'dark';
  return systemDark ? 'dark' : 'light';
}
