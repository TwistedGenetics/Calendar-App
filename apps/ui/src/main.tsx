import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Design tokens as a static stylesheet, generated from theme/tokens.ts at build
// time (scripts/build.mjs, platform-002): no inline <style>, so a strict CSP holds.
import 'synclife:tokens.css';
import './styles/base.css';
import './styles/shell.css';
import './styles/calendar.css';
import './styles/pages.css';
import './styles/mobile.css';
import './styles/account.css';
import { StoreProvider } from './state/store';
import { App } from './App';
import { readThemePref, resolveTheme } from './theme/preference';

// Apply this device's theme (Day, Night or System) before first paint to avoid a flash.
try {
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = resolveTheme(readThemePref(), dark);
  const prefs = JSON.parse(localStorage.getItem('synclife.prototype.prefs.v1') ?? '{}') as { textSize?: string };
  if (prefs.textSize) document.documentElement.dataset.textSize = prefs.textSize;
} catch {
  document.documentElement.dataset.theme = 'dark';
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <StoreProvider>
        <App />
      </StoreProvider>
    </StrictMode>,
  );
}
