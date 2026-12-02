// Entry of dist/web/native-ocr.js (scripts/build-web.ts): runs once, before app.js,
// in the Capacitor web view. See native-ocr-entry.ts. Writes no logs.
import { registerNativeOcr } from './native-ocr-entry';

registerNativeOcr(globalThis);
