// Benchmark/test rendering helpers (Node only): synthetic rota sheets and synthetic
// "photographs" of them, rendered by Playwright + Chrome into in-memory images.
import { chromium, type Browser } from 'playwright';
import { renderHtml, type HtmlStyle, type TableSpec } from '../fixtures/builder';
import { renderPhotoHtml, type PhotoStyle } from '../fixtures/photo';

export async function launchBrowser(): Promise<Browser | null> {
  for (const opts of [{}, { executablePath: '/usr/bin/google-chrome' }]) {
    try {
      return await chromium.launch(opts);
    } catch {
      /* try the next option */
    }
  }
  return null;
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
export async function renderPhoto(browser: Browser, spec: TableSpec, style: HtmlStyle, photo: PhotoStyle, scale: number, jpegQuality?: number, extraCss = ''): Promise<Rendered> {
  const page = await browser.newPage({ deviceScaleFactor: scale, viewport: { width: 3400, height: 2400 } });
  try {
    await page.setContent(renderPhotoHtml(spec, style, photo, extraCss));
    const frame = page.locator('#frame');
    const shot = jpegQuality ? await frame.screenshot({ type: 'jpeg', quality: jpegQuality }) : await frame.screenshot({ type: 'png' });
    const box = (await frame.boundingBox())!;
    return { bytes: new Uint8Array(shot), mimeType: jpegQuality ? 'image/jpeg' : 'image/png', width: Math.round(box.width * scale), height: Math.round(box.height * scale) };
  } finally {
    await page.close();
  }
}
