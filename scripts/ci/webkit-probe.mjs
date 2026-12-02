#!/usr/bin/env node
// Playwright WebKit probe for CI (ISS-061): loads the built UI in WebKit, waits for the app and
// reports console errors. Stream A's `--browser webkit` e2e mode builds on this.
import { webkit } from 'playwright';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const dist = path.resolve('apps/ui/dist');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const file = path.join(dist, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
  if (!file.startsWith(dist)) return void res.writeHead(403).end();
  let body;
  try {
    body = await readFile(file);
  } catch {
    return void res.writeHead(404).end();
  }
  res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' });
  res.end(body);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await webkit.launch();
const errors = [];
let ok = false;
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'en-GB', timezoneId: 'Europe/London' });
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}/#/calendar/month`);
  await page.waitForSelector('.app[aria-busy="false"]', { timeout: 20000 });
  console.log(`webkit ${browser.version()}: app ready; ${await page.locator('[data-date]').count()} day cells`);
  ok = errors.length === 0;
  for (const e of errors) console.error(`console error: ${e}`);
} catch (e) {
  console.error(String(e));
} finally {
  await browser.close();
  server.close();
}
process.exit(ok ? 0 : 1);
