// NODE-ONLY development/benchmark OCR engine: runs the local Tesseract CLI.
// Not for the app: the in-app on-device engine is Phase 4. Never imported by the
// browser-safe entry point (tests/boundaries.test.ts enforces this).
// Privacy: the image is piped through stdin (no temporary files), results come back
// on stdout, nothing is logged, and no network is involved.
import { spawn } from 'node:child_process';
import { err, ok } from '@synclife/contracts';
import type { OcrDocument, OcrWord, Result } from '@synclife/contracts';
import { MAX_OCR_WORDS, MAX_WORD_LENGTH, sniffImageType, validateOcrDocument, type OcrEngine, type OcrImage } from '../ocr';

export interface TesseractCliOptions {
  /** Default: "tesseract" on PATH. */
  binary?: string;
  /** Default "eng". */
  lang?: string;
  /**
   * Page segmentation mode. Default 4 (single column of text of variable sizes): best of
   * 3/4/11 on the synthetic benchmark at 1x scale (docs/rota-import/BENCHMARK.md).
   */
  psm?: number;
  /** Default 60 s. */
  timeoutMs?: number;
  /** Tesseract threads (OMP_THREAD_LIMIT). Default 1 to stay polite on shared machines. */
  threads?: number;
  /** Extra "-c name=value" settings. */
  config?: Record<string, string>;
}

/** Parses Tesseract TSV output (level 5 rows are words) into an OcrDocument. */
export function parseTesseractTsv(tsv: string): Result<OcrDocument> {
  const lines = tsv.split(/\r?\n/);
  const header = lines[0]?.split('\t') ?? [];
  const col = (name: string) => header.indexOf(name);
  const idx = { level: col('level'), left: col('left'), top: col('top'), width: col('width'), height: col('height'), conf: col('conf'), text: col('text') };
  if (Object.values(idx).some((i) => i < 0)) return err('unknown', 'Text recognition returned an unexpected format.');
  let width = 0;
  let height = 0;
  const words: OcrWord[] = [];
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const f = line.split('\t');
    const n = (i: number) => Number(f[i]);
    const level = n(idx.level);
    if (level === 1) {
      width = Math.max(width, n(idx.left) + n(idx.width));
      height = Math.max(height, n(idx.top) + n(idx.height));
      continue;
    }
    if (level !== 5) continue;
    const text = f.slice(idx.text).join('\t').trim();
    const conf = n(idx.conf);
    if (!text || !Number.isFinite(conf) || conf < 0) continue;
    if (words.length >= MAX_OCR_WORDS) return err('invalid', 'The image contains too much text to be a rota.');
    const x0 = n(idx.left);
    const y0 = n(idx.top);
    words.push({ text: text.slice(0, MAX_WORD_LENGTH), confidence: Math.min(1, conf / 100), bbox: { x0, y0, x1: x0 + n(idx.width), y1: y0 + n(idx.height) } });
  }
  if (!width || !height) {
    width = Math.max(1, ...words.map((w) => w.bbox.x1));
    height = Math.max(1, ...words.map((w) => w.bbox.y1));
  }
  return validateOcrDocument({ width, height, words });
}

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
    this.opts = { binary: 'tesseract', lang: 'eng', psm: 4, timeoutMs: 60_000, threads: 1, config: {}, ...options };
    this.name = `tesseract-cli (${this.opts.lang}, psm ${this.opts.psm})`;
  }

  /** Tesseract version string, or null when the binary is not available. */
  async version(): Promise<string | null> {
    const r = await run(this.opts.binary, ['--version'], null, 10_000, process.env);
    if (r.code !== 0) return null;
    return /tesseract\s+v?([\d.]+)/i.exec(r.stdout)?.[1] ?? null;
  }

  async recognize(image: OcrImage, options: { signal?: AbortSignal } = {}): Promise<Result<OcrDocument>> {
    if (!sniffImageType(image.bytes)) return err('invalid', 'The file is not a supported image.');
    const args = ['stdin', 'stdout', '-l', this.opts.lang, '--psm', String(this.opts.psm)];
    for (const [k, v] of Object.entries(this.opts.config)) args.push('-c', `${k}=${v}`);
    args.push('tsv');
    const env = { ...process.env, OMP_THREAD_LIMIT: String(this.opts.threads) };
    const r = await run(this.opts.binary, args, image.bytes, this.opts.timeoutMs, env, options.signal);
    if (r.code !== 0) return err('unknown', 'Text recognition failed.');
    const parsed = parseTesseractTsv(r.stdout);
    return parsed.ok ? ok(parsed.value) : parsed;
  }
}
