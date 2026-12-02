// Entry of dist/web/native-shell.js (scripts/build-web.ts): runs once, before app.js,
// in the Capacitor web view, and registers what the native app provides. Each part is
// feature-detected and does nothing outside the app or without its plugin:
//   - on-device OCR (Apple Vision / ML Kit): native-ocr-entry.ts
//   - Keychain / Keystore secure storage: native-storage-entry.ts
// Writes no logs.
import { registerNativeOcr } from './native-ocr-entry';
import { registerNativeSecureStorage } from './native-storage-entry';

registerNativeSecureStorage(globalThis);
registerNativeOcr(globalThis);
