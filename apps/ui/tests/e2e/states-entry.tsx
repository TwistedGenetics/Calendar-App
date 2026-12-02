// TEST BUILD ONLY (like ocr-entry.ts): the app as main.tsx starts it, but on a platform whose
// secure storage is protected ('os'), with household-server connections that can resume a
// session, and with a test hook to dispatch store actions. Used by scripts/e2e.mjs to render the
// "Stay signed in" and "session ended" states for baseline proposals. Never in dist/.
import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import 'synclife:tokens.css';
import '../../src/styles/base.css';
import '../../src/styles/shell.css';
import '../../src/styles/calendar.css';
import '../../src/styles/pages.css';
import '../../src/styles/mobile.css';
import '../../src/styles/account.css';
import { ok } from '@synclife/contracts';
import type { PlatformServices } from '@synclife/contracts';
import { createDefaultPlatform } from '@synclife/platform';
import { createRemoteConnection } from '@synclife/sync';
import { StoreProvider, useStore, type Action } from '../../src/state/store';
import { App } from '../../src/App';
import { setRemoteConnectionFactory } from '../../src/services/remoteConnection';
import { readThemePref, resolveTheme } from '../../src/theme/preference';

document.documentElement.dataset.theme = resolveTheme(readThemePref(), matchMedia('(prefers-color-scheme: dark)').matches);

const base = createDefaultPlatform();
const platform: PlatformServices = { ...base, secureStorage: { ...base.secureStorage, get: base.secureStorage.get.bind(base.secureStorage), set: base.secureStorage.set.bind(base.secureStorage), delete: base.secureStorage.delete.bind(base.secureStorage), clear: base.secureStorage.clear.bind(base.secureStorage), protection: 'os' } };
setRemoteConnectionFactory((o) => {
  const c = createRemoteConnection(o);
  return { ...c, auth: { ...c.auth, resumeSession: async () => ok(null) } };
});

function TestHooks() {
  const { dispatch } = useStore();
  useEffect(() => {
    (window as unknown as { __synclifeE2E: { dispatch: (a: Action) => void } }).__synclifeE2E = { dispatch };
  }, [dispatch]);
  return null;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <StoreProvider platform={platform}>
      <App />
      <TestHooks />
    </StoreProvider>
  </StrictMode>,
);
