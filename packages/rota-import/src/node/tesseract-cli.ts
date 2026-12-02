// NODE-ONLY development/benchmark OCR engine: runs the local Tesseract CLI.
// Not for the app: the in-app on-device engine is Phase 4. Never imported by the
// browser-safe entry point (tests/boundaries.test.ts enforces this).
// Privacy: the image is piped through stdin (no temporary files), results come back
// on stdout, nothing is logged, and no network is involved.
import { spawn } from 'node:child_process';
import { ok } from '@synclife/contracts';
import type { OcrDocument, Result } from '@synclife/contracts';
import { parseTesseractTsv } from '../engines/tesseract-tsv';
import { ocrError, sniffImageType, type OcrEngine, type OcrImage, type OcrRecognizeOptions } from '../ocr';

export interface TesseractCliOptions {
  /** Default: "tesseract" on PATH. */
  binary?: string;
  /** Default "eng". */
  lang?: string;
  /**
   * Page segmentation mode for images as captured. Default 4 (single column of text of
   * variable sizes): best of 3/4/11 on the synthetic screenshot benchmark at 1x.
   */
  psm?: number;
  /** Page segmentation mode for preprocessed images (rules removed, levelled). Default 6 (one uniform block). */
  psmPreprocessed?: number;
  /** Default 60 s. */
  timeoutMs?: number;
  /** Tesseract threads (OMP_THREAD_LIMIT). Default 1 to stay polite on shared machines. */
  threads?: number;
  /** Extra "-c name=value" settings. */
  config?: Record<string, string>;
}

export { parseTesseractTsv };

function run(binary: string, args: string[], input: Uint8Array | null, timeoutMs: number, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const child = spawn(binary, args, { env, stdio: ['pipe', 'pipe', 'ignore'], signal });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    const done = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(chunks).toString('utf8') });
    };
    child.stdout.on('data', (c: Buffer) => chunks.push(c));
    child.on('error', () => done(null));
    child.on('close', (code) => done(code));
    child.stdin.on('error', () => undefined);
    if (input) child.stdin.end(Buffer.from(input.buffer, input.byteOffset, input.byteLength));
    else child.stdin.end();
  });
}

export class TesseractCliOcrEngine implements OcrEngine {
  readonly name: string;
  private readonly opts: Required<Omit<TesseractCliOptions, 'config'>> & { config: Record<string, string> };

  constructor(options: TesseractCliOptions = {}) {
    this.opts = { binary: 'tesseract', lang: 'eng', psm: 4, psmPreprocessed: 6, timeoutMs: 60_000, threads: 1, config: {}, ...options };
    this.name = `tesseract-cli (${this.opts.lang}, psm ${this.opts.psm}/${this.opts.psmPreprocessed})`;
  }

  /** Tesseract version string, or null when the binary is not available. */
  async version(): Promise<string | null> {
    const r = await run(this.opts.binary, ['--version'], null, 10_000, process.env);
    if (r.code !== 0) return null;
    return /tesseract\s+v?([\d.]+)/i.exec(r.stdout)?.[1] ?? null;
  }

  async recognize(image: OcrImage, options: OcrRecognizeOptions = {}): Promise<Result<OcrDocument>> {
    if (!sniffImageType(image.bytes)) return ocrError('unsupported_type', 'The file is not a supported image.');
    const psm = options.preprocessed ? this.opts.psmPreprocessed : this.opts.psm;
    const args = ['stdin', 'stdout', '-l', this.opts.lang, '--psm', String(psm)];
    for (const [k, v] of Object.entries(this.opts.config)) args.push('-c', `${k}=${v}`);
    args.push('tsv');
    const env = { ...process.env, OMP_THREAD_LIMIT: String(this.opts.threads) };
    const r = await run(this.opts.binary, args, image.bytes, this.opts.timeoutMs, env, options.signal);
    if (r.code !== 0) return ocrError('engine_failed', 'Text recognition failed.');
    const parsed = parseTesseractTsv(r.stdout);
    return parsed.ok ? ok(parsed.value) : parsed;
  }
}
