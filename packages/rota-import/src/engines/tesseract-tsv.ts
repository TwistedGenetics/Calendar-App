// Tesseract TSV (level 5 rows are words) -> contract OcrDocument. Shared by the
// WebAssembly engine and the Node CLI engine so both report words identically.
import { err } from '@synclife/contracts';
import type { OcrDocument, OcrWord, Result } from '@synclife/contracts';
import { MAX_OCR_WORDS, MAX_WORD_LENGTH, validateOcrDocument } from '../ocr';

export function parseTesseractTsv(tsv: string): Result<OcrDocument> {
  const lines = tsv.split(/\r?\n/);
  const header = lines[0]?.split('\t') ?? [];
  const col = (name: string) => header.indexOf(name);
  const idx = { level: col('level'), left: col('left'), top: col('top'), width: col('width'), height: col('height'), conf: col('conf'), text: col('text') };
  // Tesseract's API output (GetTSVText) has no header row: the columns are fixed.
  const fixed = Object.values(idx).some((i) => i < 0);
  if (fixed && !/^\d+\t/.test(lines[0] ?? '')) return err('unknown', 'Text recognition returned an unexpected format.');
  const at = fixed ? { level: 0, left: 6, top: 7, width: 8, height: 9, conf: 10, text: 11 } : idx;
  let width = 0;
  let height = 0;
  const words: OcrWord[] = [];
  for (const line of fixed ? lines : lines.slice(1)) {
    if (!line.trim()) continue;
    const f = line.split('\t');
    const n = (i: number) => Number(f[i]);
    const level = n(at.level);
    if (level === 1) {
      width = Math.max(width, n(at.left) + n(at.width));
      height = Math.max(height, n(at.top) + n(at.height));
      continue;
    }
    if (level !== 5) continue;
    const text = f.slice(at.text).join('\t').trim().normalize('NFC');
    const conf = n(at.conf);
    if (!text || !Number.isFinite(conf) || conf < 0) continue;
    if (words.length >= MAX_OCR_WORDS) return err('invalid', 'The image contains too much text to be a rota.');
    const x0 = n(at.left);
    const y0 = n(at.top);
    words.push({ text: text.slice(0, MAX_WORD_LENGTH), confidence: Math.min(1, conf / 100), bbox: { x0, y0, x1: x0 + n(at.width), y1: y0 + n(at.height) } });
  }
  if (!width || !height) {
    width = Math.max(1, ...words.map((w) => w.bbox.x1));
    height = Math.max(1, ...words.map((w) => w.bbox.y1));
  }
  return validateOcrDocument({ width, height, words });
}
