import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/base.css';
import './styles/shell.css';
import './styles/calendar.css';
import './styles/pages.css';
import { tokensToCss } from './theme/tokens';
import { StoreProvider } from './state/store';
import { App } from './App';

// Design tokens -> CSS custom properties (one source of truth, see tokens.ts).
const style = document.createElement('style');
style.id = 'synclife-tokens';
style.textContent = tokensToCss();
document.head.appendChild(style);

// Apply the stored or system theme before first paint to avoid a flash.
try {
  const prefs = JSON.parse(localStorage.getItem('synclife.prototype.prefs.v1') ?? '{}') as { theme?: string; textSize?: string };
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = prefs.theme === 'light' || prefs.theme === 'dark' ? prefs.theme : dark ? 'dark' : 'light';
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
