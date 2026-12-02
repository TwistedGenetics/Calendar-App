// TEST BUILD ONLY: the app with a fake on-device OCR engine registered first
// (see fake-ocr.ts). Module order matters: the engine is registered before the app starts.
import './fake-ocr';
import '../../src/main';
