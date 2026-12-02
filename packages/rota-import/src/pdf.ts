// PDF rotas. A PDF with a text layer is read directly (exact text and positions, no
// OCR); a scanned PDF is rendered page by page and read like a photo. PDF parsing is a
// host service: the app injects pdf.js (pdfjs-dist, Apache-2.0) through `PdfSource`, so
// this package never loads code itself. The PDF is untrusted: text outside the page,
// rotated or tiny text is dropped, and nothing in it is ever executed.
import { err, ok } from '@synclife/contracts';
import type { OcrDocument, OcrWord, Result } from '@synclife/contracts';
import { fingerprintBytes } from './fingerprint';
import { encodePng, preprocessRota, type RgbaImage } from './image/index';
import { MAX_OCR_WORDS, MAX_WORD_LENGTH, validateOcrDocument, type OcrEngine, type OcrImage } from './ocr';
import { cleanText } from './text';

/** One run of text on a page, in page units (PDF points at scale 1), top-left origin. */
export interface PdfTextItem {
  str: string;
  /** Left edge of the run's baseline. */
  x: number;
  /** Baseline y (from the top of the page). */
  y: number;
  width: number;
  /** Font size. */
  height: number;
}

export interface PdfPageText {
  width: number;
  height: number;
  items: PdfTextItem[];
}

export interface PdfSource {
  /** Text layer of every page (up to `maxPages`). */
  readText(bytes: Uint8Array, maxPages: number): Promise<Result<PdfPageText[]>>;
  /** Renders a page to RGBA pixels at `scale` (1 = 72 dpi). Optional: without it scanned PDFs are refused. */
  renderPage?(bytes: Uint8Array, pageIndex: number, scale: number): Promise<Result<RgbaImage>>;
}

export const MAX_PDF_PAGES = 10;
/** Pixels of page height per PDF point when stacking pages (also the evidence coordinate scale). */
const PX_PER_PT = 2;
const PAGE_GAP = 40;

/** Splits a text run into words with proportional horizontal positions. */
function wordsOf(item: PdfTextItem, dx: number, dy: number): OcrWord[] {
  const text = cleanText(item.str);
  if (!text) return [];
  const out: OcrWord[] = [];
  const total = item.str.length || 1;
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  const src = item.str;
  while ((m = re.exec(src))) {
    const word = cleanText(m[0]);
    if (!word) continue;
    const x0 = item.x + (item.width * m.index) / total;
    const x1 = item.x + (item.width * (m.index + m[0].length)) / total;
    const top = item.y - 0.78 * item.height;
    const bottom = item.y + 0.22 * item.height;
    out.push({ text: word.slice(0, MAX_WORD_LENGTH), confidence: 0.99, bbox: { x0: (x0 + dx) * PX_PER_PT, y0: (top + dy) * PX_PER_PT, x1: (x1 + dx) * PX_PER_PT, y1: (bottom + dy) * PX_PER_PT } });
  }
  return out;
}

/** Text layer -> one OcrDocument (pages stacked top to bottom, PX_PER_PT pixels per point). */
export function documentFromPdfText(pages: PdfPageText[]): Result<OcrDocument> {
  const words: OcrWord[] = [];
  let offset = 0;
  let width = 1;
  for (const page of pages) {
    if (!(page.width > 0 && page.height > 0 && page.width < 20_000 && page.height < 20_000)) return err('invalid', 'The PDF page size is not valid.');
    width = Math.max(width, page.width);
    for (const item of page.items) {
      // Untrusted geometry: text outside the page or too small to read is not part of the rota.
      if (!Number.isFinite(item.x) || !Number.isFinite(item.y) || !Number.isFinite(item.width) || !Number.isFinite(item.height)) continue;
      if (item.height < 3 || item.height > 200 || item.width <= 0) continue;
      if (item.x < 0 || item.y - item.height < 0 || item.x + item.width > page.width + 1 || item.y > page.height + 1) continue;
      for (const w of wordsOf(item, 0, offset)) {
        if (words.length >= MAX_OCR_WORDS) return err('invalid', 'The PDF contains too much text to be a rota.');
        words.push(w);
      }
    }
    offset += page.height + PAGE_GAP;
  }
  return validateOcrDocument({ width: Math.ceil(width * PX_PER_PT), height: Math.ceil(Math.max(1, offset - PAGE_GAP) * PX_PER_PT), words });
}

/** Merges per-page OCR results into one document (pages stacked top to bottom). */
function stackDocuments(docs: OcrDocument[]): Result<OcrDocument> {
  const words: OcrWord[] = [];
  let offset = 0;
  let width = 1;
  for (const d of docs) {
    width = Math.max(width, d.width);
    for (const w of d.words) words.push({ ...w, bbox: { x0: w.bbox.x0, y0: w.bbox.y0 + offset, x1: w.bbox.x1, y1: w.bbox.y1 + offset } });
    offset += d.height + PAGE_GAP;
  }
  if (words.length > MAX_OCR_WORDS) return err('invalid', 'The PDF contains too much text to be a rota.');
  return validateOcrDocument({ width, height: Math.max(1, offset - PAGE_GAP), words });
}

type Attempt = () => Promise<Result<{ doc: OcrDocument; page: null }>>;

/** Readings of a PDF: its text layer when it has one, otherwise rendered pages through OCR. */
export async function pdfAttempts(bytes: Uint8Array, source: PdfSource, opts: { ocrEngine?: OcrEngine }): Promise<Result<{ fingerprint: string; attempts: Attempt[] }>> {
  const fingerprint = fingerprintBytes('pdf', bytes);
  let pages: Result<PdfPageText[]>;
  try {
    pages = await source.readText(bytes, MAX_PDF_PAGES);
  } catch {
    return err('invalid', 'The PDF could not be read.');
  }
  if (!pages.ok) return err('invalid', 'The PDF could not be read.');
  const textChars = pages.value.reduce((n, p) => n + p.items.reduce((k, i) => k + cleanText(i.str).length, 0), 0);
  if (textChars >= 20) {
    const doc = documentFromPdfText(pages.value);
    if (!doc.ok) return doc;
    return ok({ fingerprint, attempts: [async () => ok({ doc: doc.value, page: null })] });
  }
  // No usable text layer: a scanned PDF.
  const engine = opts.ocrEngine;
  if (!source.renderPage || !engine) return err('invalid', 'This PDF is a scan without text. Reading scanned PDFs is not available in this build; use a photo of the rota instead.');
  const render = source.renderPage.bind(source);
  const count = Math.min(pages.value.length, MAX_PDF_PAGES);
  return ok({
    fingerprint,
    attempts: [
      async () => {
        const docs: OcrDocument[] = [];
        for (let i = 0; i < count; i++) {
          const rgba = await render(bytes, i, 3);
          if (!rgba.ok) return err('invalid', 'The PDF could not be read.');
          const pre = preprocessRota(rgba.value, { detectPaper: false });
          if (!pre.ok) return pre;
          const image = pre.value.image;
          let png: Uint8Array | null = null;
          const ocrImage = { mimeType: 'image/png', pixels: { width: image.width, height: image.height, channels: 1 as const, data: image.data } } as OcrImage;
          Object.defineProperty(ocrImage, 'bytes', { enumerable: true, get: () => (png ??= encodePng(image)) });
          let r: Result<OcrDocument>;
          try {
            r = await engine.recognize(ocrImage, { preprocessed: true });
          } catch {
            return err('unknown', 'Text recognition failed.');
          }
          if (!r.ok) return err('unknown', 'Text recognition failed.');
          const v = validateOcrDocument(r.value);
          if (!v.ok) return err('unknown', 'Text recognition returned an unusable result.');
          docs.push(v.value);
        }
        const doc = stackDocuments(docs);
        return doc.ok ? ok({ doc: doc.value, page: null }) : doc;
      },
    ],
  });
}

/** The parts of pdf.js (pdfjs-dist 4-6) used here; the host passes the module it bundles. */
export interface PdfJsLike {
  getDocument(params: Record<string, unknown>): { promise: Promise<PdfJsDocument>; destroy(): Promise<void> };
}
interface PdfJsDocument {
  numPages: number;
  getPage(n: number): Promise<PdfJsPage>;
  /** pdf.js's own canvas factory (Node: @napi-rs/canvas; browsers: DOM canvas). */
  canvasFactory?: { create(w: number, h: number): { canvas: unknown; context: unknown } };
}
interface PdfJsPage {
  getViewport(o: { scale: number }): { width: number; height: number; convertToViewportPoint(x: number, y: number): number[] };
  getTextContent(): Promise<{ items: unknown[] }>;
  render(o: Record<string, unknown>): { promise: Promise<void> };
  cleanup(): void;
}

export interface PdfJsSourceOptions {
  /** Creates a 2D canvas for rendering scanned pages (browser default: OffscreenCanvas). */
  createCanvas?: (width: number, height: number) => { canvas: unknown; context: { getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } } } | null;
}

/** PdfSource on top of an injected pdf.js module. Scripting, XFA, eval and font loading are off. */
export function createPdfJsSource(pdfjs: PdfJsLike, options: PdfJsSourceOptions = {}): PdfSource {
  const open = (bytes: Uint8Array) =>
    pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, enableXfa: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: true, verbosity: 0 });
  return {
    async readText(bytes, maxPages) {
      const task = open(bytes);
      try {
        const doc = await task.promise;
        const pages: PdfPageText[] = [];
        for (let n = 1; n <= Math.min(doc.numPages, maxPages); n++) {
          const page = await doc.getPage(n);
          const vp = page.getViewport({ scale: 1 });
          const content = await page.getTextContent();
          const items: PdfTextItem[] = [];
          for (const raw of content.items) {
            const it = raw as { str?: unknown; transform?: unknown; width?: unknown };
            if (typeof it.str !== 'string' || !Array.isArray(it.transform) || typeof it.width !== 'number') continue;
            const [a, b, c, d, e, f] = it.transform as number[];
            if ([a, b, c, d, e, f].some((v) => typeof v !== 'number' || !Number.isFinite(v))) continue;
            if (Math.abs(b!) > 0.01 * Math.abs(a!) || Math.abs(c!) > 0.01 * Math.abs(d!)) continue; // rotated text
            const [x, y] = vp.convertToViewportPoint(e!, f!) as [number, number];
            items.push({ str: it.str, x, y, width: it.width, height: Math.abs(d!) });
          }
          pages.push({ width: vp.width, height: vp.height, items });
          page.cleanup();
        }
        return ok(pages);
      } catch {
        return err('invalid', 'The PDF could not be read.');
      } finally {
        void task.destroy().catch(() => undefined);
      }
    },
    async renderPage(bytes, pageIndex, scale) {
      const task = open(bytes);
      try {
        const doc = await task.promise;
        const page = await doc.getPage(pageIndex + 1);
        const vp = page.getViewport({ scale });
        const w = Math.ceil(vp.width);
        const h = Math.ceil(vp.height);
        if (w * h > 40_000_000) return err('invalid', 'The PDF page is too large.');
        const made =
          options.createCanvas?.(w, h) ??
          (doc.canvasFactory ? (doc.canvasFactory.create(w, h) as ReturnType<NonNullable<PdfJsSourceOptions['createCanvas']>>) : null) ??
          (() => {
            const Off = (globalThis as { OffscreenCanvas?: new (w: number, h: number) => { getContext(t: '2d'): unknown } }).OffscreenCanvas;
            if (!Off) return null;
            const canvas = new Off(w, h);
            return { canvas, context: canvas.getContext('2d') as { getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } } };
          })();
        if (!made) return err('invalid', 'Rendering PDF pages is not available on this device.');
        await page.render({ canvasContext: made.context, canvas: made.canvas, viewport: vp, background: 'white' }).promise;
        const data = made.context.getImageData(0, 0, w, h).data;
        page.cleanup();
        return ok({ width: w, height: h, data: new Uint8ClampedArray(data) });
      } catch {
        return err('invalid', 'The PDF could not be read.');
      } finally {
        void task.destroy().catch(() => undefined);
      }
    },
  };
}
