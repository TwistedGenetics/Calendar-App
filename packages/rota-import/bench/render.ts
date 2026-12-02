// Benchmark/test rendering helpers (Node only): synthetic rota sheets and synthetic
// "photographs" of them, rendered by Playwright + Chrome into in-memory images.
import type { Browser } from 'playwright';
import { launchChrome } from './environment';
import { renderHtml, type HtmlStyle, type TableSpec } from '../fixtures/builder';
import { renderPhotoHtml, type PhotoStyle } from '../fixtures/photo';

/** Chrome for rendering (see bench/environment.ts for SYNCLIFE_CHROME). */
export async function launchBrowser(): Promise<Browser | null> {
  return launchChrome();
}

export interface Rendered {
  bytes: Uint8Array;
  mimeType: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
}

/** Flat screenshot of the sheet (as in the sprint-1 benchmark). */
export async function renderScreen(browser: Browser, spec: TableSpec, style: HtmlStyle, scale: number): Promise<Rendered> {
  const page = await browser.newPage({ deviceScaleFactor: scale, viewport: { width: 3000, height: 1200 } });
  try {
    await page.setContent(renderHtml(spec, style));
    const sheet = page.locator('#sheet');
    const png = await sheet.screenshot({ type: 'png' });
    const box = (await sheet.boundingBox())!;
    return { bytes: new Uint8Array(png), mimeType: 'image/png', width: Math.round(box.width * scale), height: Math.round(box.height * scale) };
  } finally {
    await page.close();
  }
}

/** Synthetic photo of the sheet on a desk. JPEG when `jpegQuality` is given. */
export async function renderPhoto(browser: Browser, spec: TableSpec, style: HtmlStyle, photo: PhotoStyle, scale: number, jpegQuality?: number, extraCss = '', frame?: { width: number; height: number }): Promise<Rendered> {
  const page = await browser.newPage({ deviceScaleFactor: scale, viewport: { width: 3400, height: 2400 } });
  try {
    await page.setContent(renderPhotoHtml(spec, style, photo, extraCss, frame));
    const frameEl = page.locator('#frame');
    const shot = jpegQuality ? await frameEl.screenshot({ type: 'jpeg', quality: jpegQuality }) : await frameEl.screenshot({ type: 'png' });
    const box = (await frameEl.boundingBox())!;
    return { bytes: new Uint8Array(shot), mimeType: jpegQuality ? 'image/jpeg' : 'image/png', width: Math.round(box.width * scale), height: Math.round(box.height * scale) };
  } finally {
    await page.close();
  }
}
