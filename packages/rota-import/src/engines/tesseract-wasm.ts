// WebAssembly Tesseract engine (vendored tesseract.js-core 7.0.0, LSTM-only build, with
// the English model from tessdata_fast). Browser-safe: no Node imports, no network.
// The Emscripten module, its .wasm and the language data are supplied by the host from
// files shipped with the app (never a CDN), checked against pinned SHA-256 digests, and
// run either in a Web Worker (tesseract-worker.ts + createTesseractWorkerEngine) or on
// the calling thread (createTesseractWasmEngine: Node tests, benchmark, Electron main).
import { ok } from '@synclife/contracts';
import type { OcrDocument, Result } from '@synclife/contracts';
import { ocrError, sniffImageType, type OcrEngine, type OcrImage, type OcrPixels, type OcrRecognizeOptions } from '../ocr';
import { sha256, toHex } from '../sha256';
import { parseTesseractTsv } from './tesseract-tsv';
import { VENDORED_TESSERACT } from './vendor-manifest';

/** The subset of the tesseract.js-core (WebIDL binder) API this engine uses. */
export interface TessBaseApi {
  Init(datapath: string | null, language: string, oem: number): number;
  SetPageSegMode(mode: number): void;
  SetVariable(name: string, value: string): boolean;
  SetImageFile(): void;
  Recognize(monitor: null): number;
  GetTSVText(page: number): string;
  Clear(): void;
  End(): void;
}

export interface TesseractCoreModule {
  TessBaseAPI: new () => TessBaseApi;
  FS: { writeFile(path: string, data: Uint8Array): void; unlink(path: string): void };
  destroy?(obj: unknown): void;
}

export type TesseractCoreFactory = (options: {
  wasmBinary: Uint8Array;
  print: (s: string) => void;
  printErr: (s: string) => void;
  locateFile?: (path: string) => string;
}) => Promise<TesseractCoreModule>;

export interface TesseractWasmAssets {
  /** The Emscripten factory (global `TesseractCore` of tesseract-core-*.js). */
  factory: TesseractCoreFactory;
  /** Bytes of the matching tesseract-core-*.wasm. */
  wasmBinary: Uint8Array;
  /** Bytes of `<lang>.traineddata`. */
  langData: Uint8Array;
  /** Default "eng". */
  lang?: string;
  /**
   * Expected SHA-256 (hex) of `wasmBinary` and `langData`. By default they must match the
   * vendored files (vendor/tesseract/README.md); `null` skips a check (only for other,
   * separately reviewed files).
   */
  expectedSha256?: { wasm?: string | null; lang?: string | null };
}

export const OEM_LSTM_ONLY = 1;
export const PSM_SINGLE_COLUMN = 4;
export const PSM_SINGLE_BLOCK = 6;

const silent = () => undefined;

async function digestHex(bytes: Uint8Array): Promise<string> {
  const subtle = (globalThis as { crypto?: { subtle?: { digest(a: string, d: Uint8Array): Promise<ArrayBuffer> } } }).crypto?.subtle;
  if (subtle) {
    try {
      return toHex(new Uint8Array(await subtle.digest('SHA-256', bytes)));
    } catch {
      /* fall back to the pure TypeScript implementation */
    }
  }
  return toHex(sha256(bytes));
}

/** Checks a downloaded-with-the-app asset against its pinned digest. */
export async function verifyAsset(bytes: Uint8Array, expected: string | null | undefined): Promise<boolean> {
  if (expected === null) return true;
  if (!expected) return false;
  return (await digestHex(bytes)) === expected.toLowerCase();
}

/** True when this runtime supports WebAssembly SIMD (choose the -simd- build). */
export function wasmSimdSupported(): boolean {
  try {
    // (module (func (result v128) i32.const 0 i8x16.splat i8x16.popcnt))
    const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
    return WebAssembly.validate(bytes);
  } catch {
    return false;
  }
}

/** One initialised Tesseract instance. Not thread-safe: calls are serialised. */
export class TesseractWasmSession {
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly module: TesseractCoreModule,
    private readonly api: TessBaseApi,
  ) {}

  static async create(assets: TesseractWasmAssets): Promise<Result<TesseractWasmSession>> {
    const lang = assets.lang ?? 'eng';
    if (!/^[a-z_]{3,16}$/.test(lang)) return ocrError('engine_unavailable', 'Unsupported recognition language.');
    const exp = assets.expectedSha256;
    const wasmOk = exp && exp.wasm !== undefined ? await verifyAsset(assets.wasmBinary, exp.wasm) : await matchesAnyVendoredWasm(assets.wasmBinary);
    if (!wasmOk) return ocrError('engine_unavailable', 'The text recognition engine files do not match the app build.');
    const langExpected = exp && exp.lang !== undefined ? exp.lang : lang === 'eng' ? VENDORED_TESSERACT.files['eng.traineddata'] : undefined;
    if (!(await verifyAsset(assets.langData, langExpected))) return ocrError('engine_unavailable', 'The text recognition language data does not match the app build.');
    try {
      const module = await assets.factory({ wasmBinary: assets.wasmBinary, print: silent, printErr: silent, locateFile: (p) => p });
      module.FS.writeFile(`${lang}.traineddata`, assets.langData);
      const api = new module.TessBaseAPI();
      if (api.Init(null, lang, OEM_LSTM_ONLY) !== 0) return ocrError('engine_unavailable', 'Text recognition could not start.');
      // Rotas are tables of short tokens: keep spaces between columns as word breaks.
      api.SetVariable('preserve_interword_spaces', '0');
      return ok(new TesseractWasmSession(module, api));
    } catch {
      return ocrError('engine_unavailable', 'Text recognition could not start.');
    }
  }

  /** Recognises grey/RGBA pixels, or an encoded image (decoded by Leptonica inside the module). */
  recognize(input: { pixels?: OcrPixels; bytes?: Uint8Array }, psm: number): Promise<Result<OcrDocument>> {
    const run = async (): Promise<Result<OcrDocument>> => {
      try {
        this.api.SetPageSegMode(psm);
        if (input.pixels) {
          // The binder's SetImage(Uint8Array) only borrows a temporary copy, so pixels go in as a
          // binary greyscale PNM file that Leptonica reads without decompression.
          const pgm = toPgm(input.pixels);
          if (!pgm) return ocrError('unreadable_image', 'The image is not valid.');
          this.module.FS.writeFile('/input', pgm);
          this.api.SetImageFile();
        } else if (input.bytes && sniffImageType(input.bytes)) {
          this.module.FS.writeFile('/input', input.bytes);
          this.api.SetImageFile();
        } else return ocrError('unsupported_type', 'The file is not a supported image.');
        if (this.api.Recognize(null) !== 0) return ocrError('engine_failed', 'Text recognition failed.');
        const parsed = parseTesseractTsv(this.api.GetTSVText(0));
        this.api.Clear();
        try {
          this.module.FS.unlink('/input');
        } catch {
          /* no encoded input was written */
        }
        return parsed.ok ? parsed : parsed.error.reason ? parsed : ocrError('engine_failed', 'Text recognition returned an unusable result.');
      } catch {
        return ocrError('engine_failed', 'Text recognition failed.');
      }
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  dispose(): void {
    try {
      this.api.End();
      this.module.destroy?.(this.api);
    } catch {
      /* already released */
    }
  }
}

/** Binary PGM (P5) of grey or RGBA pixels (RGBA is converted with Rec. 601 luma). */
export function toPgm(p: OcrPixels): Uint8Array | null {
  const { width, height, channels, data } = p;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || (channels !== 1 && channels !== 4) || data.length !== width * height * channels) return null;
  const header = new TextEncoder().encode(`P5\n${width} ${height}\n255\n`);
  const out = new Uint8Array(header.length + width * height);
  out.set(header);
  if (channels === 1) out.set(data, header.length);
  else for (let i = 0, o = header.length; i < width * height; i++, o++) out[o] = (data[i * 4]! * 299 + data[i * 4 + 1]! * 587 + data[i * 4 + 2]! * 114) / 1000;
  return out;
}

async function matchesAnyVendoredWasm(bytes: Uint8Array): Promise<boolean> {
  const hex = await digestHex(bytes);
  return Object.entries(VENDORED_TESSERACT.files).some(([name, sha]) => name.endsWith('.wasm') && sha === hex);
}

export interface TesseractWasmEngineOptions {
  /** Loads the assets on first use (so constructing the engine costs nothing). */
  load: () => Promise<TesseractWasmAssets>;
  /** PSM for images as captured. Default 4. */
  psm?: number;
  /** PSM for preprocessed images. Default 6. */
  psmPreprocessed?: number;
}

/** In-thread WebAssembly engine (tests, benchmark, Electron main process). Browsers should use the worker engine. */
export function createTesseractWasmEngine(options: TesseractWasmEngineOptions): OcrEngine {
  let session: Promise<Result<TesseractWasmSession>> | null = null;
  const psm = options.psm ?? PSM_SINGLE_COLUMN;
  const psmPre = options.psmPreprocessed ?? PSM_SINGLE_BLOCK;
  return {
    name: `tesseract-wasm ${VENDORED_TESSERACT.version}`,
    acceptsPixels: true,
    async recognize(image: OcrImage, opts: OcrRecognizeOptions = {}) {
      if (opts.signal?.aborted) return ocrError('cancelled', 'Text recognition was cancelled.');
      session ??= options.load().then(
        (assets) => TesseractWasmSession.create(assets),
        () => ocrError('engine_unavailable', 'Text recognition could not start.'),
      );
      const s = await session;
      if (!s.ok) {
        session = null;
        return s;
      }
      const result = await s.value.recognize(image.pixels ? { pixels: image.pixels } : { bytes: image.bytes }, opts.preprocessed ? psmPre : psm);
      if (opts.signal?.aborted) return ocrError('cancelled', 'Text recognition was cancelled.');
      return result;
    },
    async dispose() {
      const s = session ? await session : null;
      if (s?.ok) s.value.dispose();
      session = null;
    },
  };
}
