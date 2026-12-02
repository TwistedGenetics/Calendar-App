#!/usr/bin/env node
// Real-Safari smoke test (ISS-061). No dependencies: raw W3C WebDriver over HTTP with fetch.
// Serves apps/ui/dist on 127.0.0.1 with the same strict CSP as the e2e run, then drives the
// browser through the main flows: month, week, day and agenda, an event, the sample rota
// (read, import, undo) and the Day / Night / System themes. Any failed step, and any page
// error, unhandled rejection, console.error or CSP violation, fails the run (exit 1).
//
//   CI (macOS runner):  sudo safaridriver --enable && safaridriver -p 4444 &
//                       node apps/ui/scripts/safari-smoke.mjs --driver http://127.0.0.1:4444
//   Local check of the WebDriver flow with Chrome (no Safari on Linux):
//                       chromedriver --port=9515 --disable-build-check &
//                       node apps/ui/scripts/safari-smoke.mjs --driver http://127.0.0.1:9515 --browser-name chrome --chrome-binary /usr/bin/google-chrome
//
// Safari's WebDriver has no console log endpoint, so errors are caught in the page: the smoke
// server adds one same-origin script (/__smoke-hook.js) before app.js in index.html (allowed by
// script-src 'self'; the shipped bundle is unchanged), and the same hook is injected again with
// execute/sync after each navigation. Results: apps/ui/test-results/safari-smoke.json.
// The server and WebDriver helper follow scripts/ci/safari-probe.mjs (lead-owned; copied, not imported).
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (flag, fallback) => (process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : fallback);
const driver = arg('--driver', 'http://127.0.0.1:4444').replace(/\/$/, '');
const browserName = arg('--browser-name', 'safari');
const chromeBinary = arg('--chrome-binary', undefined);
const dist = path.resolve(arg('--dist', path.join(root, 'dist')));
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'";
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

/** Records page errors, unhandled rejections, console.error and CSP violations in window.__smokeErrors (idempotent). */
const HOOK = `(() => {
  if (window.__smokeErrors) return;
  const errors = (window.__smokeErrors = []);
  const add = (kind, text) => errors.push(kind + ': ' + String(text).slice(0, 300));
  addEventListener('error', (e) => add('error', e.message || (e.target && e.target.src) || e.type), true);
  addEventListener('unhandledrejection', (e) => add('unhandledrejection', e.reason && e.reason.message ? e.reason.message : e.reason));
  addEventListener('securitypolicyviolation', (e) => { const t = e.target; const host = t && t.getRootNode && t.getRootNode().host; add('csp', [e.violatedDirective, e.effectiveDirective, e.blockedURI, 'src=' + e.sourceFile + ':' + e.lineNumber + ':' + e.columnNumber, 'sample=' + JSON.stringify(e.sample), 'target=' + (t && t.nodeName) + ' ' + (t && t.outerHTML ? t.outerHTML.slice(0, 160) : ''), 'host=' + (host ? host.nodeName + ' ' + (host.outerHTML || '').slice(0, 120) : '-')].join(' ')); }, true);
  const original = console.error.bind(console);
  console.error = (...a) => { add('console.error', a.map(String).join(' ')); original(...a); };
})();`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/__smoke-hook.js') return void res.writeHead(200, { 'content-type': 'text/javascript', 'content-security-policy': CSP }).end(HOOK);
  const file = path.join(dist, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
  if (!file.startsWith(dist)) return void res.writeHead(403).end();
  let body;
  try {
    body = await readFile(file);
  } catch {
    return void res.writeHead(404).end();
  }
  if (file.endsWith('index.html')) body = Buffer.from(body.toString('utf8').replace('<script defer src="./app.js"></script>', '<script src="./__smoke-hook.js"></script>\n    <script defer src="./app.js"></script>'));
  res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream', 'content-security-policy': CSP }).end(body);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

async function wd(method, route, body) {
  const r = await fetch(`${driver}${route}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${route}: ${r.status} ${JSON.stringify(json.value ?? json).slice(0, 300)}`);
  return json.value;
}

let id = '';
const exec = (script, ...args) => wd('POST', `/session/${id}/execute/sync`, { script, args });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Polls a script until it returns something truthy. */
async function until(script, what, timeoutMs = 10_000, ...args) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await exec(script, ...args);
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(150);
  }
}
async function find(xpath, what = xpath, timeoutMs = 10_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      // A W3C element reference: one key (the web element identifier) whose value is the element ID.
      const el = await wd('POST', `/session/${id}/element`, { using: 'xpath', value: xpath });
      const ref = el && Object.values(el)[0];
      if (typeof ref !== 'string') throw new Error(`unexpected element reference ${JSON.stringify(el)}`);
      return ref;
    } catch (e) {
      if (Date.now() > end) throw new Error(`${what} not found (${String(e.message).slice(0, 120)})`);
      await sleep(150);
    }
  }
}
/** A real WebDriver click on the element (scrolled into view by the driver). */
const click = async (xpath, what) => wd('POST', `/session/${id}/element/${await find(xpath, what)}/click`, {});
const text = (s) => `normalize-space(.)=${JSON.stringify(s)}`;
const button = (label) => `//button[${text(label)} or @aria-label=${JSON.stringify(label)}]`;
const injectHook = () => exec(`${HOOK}; return true;`);
const errorsSoFar = () => exec('return (window.__smokeErrors || []).slice();');

const steps = [];
async function step(name, fn) {
  const started = Date.now();
  try {
    await fn();
    await injectHook();
    const errors = await errorsSoFar();
    if (errors.length) throw new Error(`page errors: ${errors.join(' | ')}`);
    steps.push({ name, ok: true, ms: Date.now() - started });
    console.log(`  ✓ ${name}`);
  } catch (e) {
    steps.push({ name, ok: false, ms: Date.now() - started, error: String(e.message ?? e).split('\n')[0] });
    console.log(`  ✗ ${name}\n      ${String(e.message ?? e).split('\n')[0]}`);
  }
}
const view = (label) => `//div[@role='group' and @aria-label='Calendar view']//button[${text(label)}]`;
const nav = (label) => `//aside[contains(@class,'sidebar')]//button[contains(@class,'nav-item') and ${text(label)}]`;
const theme = () => exec('return document.documentElement.dataset.theme;');

let failed = false;
let session = null;
try {
  const capabilities =
    browserName === 'safari'
      ? { browserName: 'safari' }
      : { browserName, ...(chromeBinary ? { 'goog:chromeOptions': { binary: chromeBinary, args: ['--headless=new', '--no-sandbox', '--window-size=1440,900'] } } : {}) };
  session = await wd('POST', '/session', { capabilities: { alwaysMatch: capabilities } });
  id = session.sessionId;
  console.log(`${session.capabilities.browserName} ${session.capabilities.browserVersion} on ${session.capabilities.platformName}, serving ${base}`);
  await wd('POST', `/session/${id}/window/rect`, { width: 1440, height: 900 }).catch(() => undefined);

  await step('the app loads (strict CSP) and shows the month', async () => {
    await wd('POST', `/session/${id}/url`, { url: `${base}/#/calendar/month` });
    await until(`return !!document.querySelector('.app[aria-busy="false"]')`, 'the app to finish loading', 20_000);
    const r = await exec(`return { title: (document.querySelector('.period-title') || {}).textContent || '', days: document.querySelectorAll('.day-cell[data-date]').length, hooked: Array.isArray(window.__smokeErrors) }`);
    if (!r.hooked) throw new Error('the error hook did not load before the app');
    if (!r.title || r.days < 28) throw new Error(`month view incomplete: ${JSON.stringify(r)}`);
  });
  // Self-test, so a clean run means something in this browser: a thrown error is caught, then cleared.
  await (async () => {
    // (An error thrown by a driver-injected script has no origin and is muted to "Script error.",
    // so the self-test uses the two channels the app's own errors reach: console.error and the error event.)
    await exec(`console.error('smoke self-test (console)'); dispatchEvent(new ErrorEvent('error', { message: 'smoke self-test (event)' })); return true;`);
    const caught = await until(`const e = window.__smokeErrors || []; return e.some((x) => x.includes('self-test (console)')) && e.some((x) => x.includes('self-test (event)'))`, 'the hook to record both', 5000).catch(() => false);
    await exec('window.__smokeErrors && (window.__smokeErrors.length = 0); return true;');
    steps.push({ name: 'the error hook records page errors (self-test)', ok: !!caught, ms: 0, ...(caught ? {} : { error: 'a thrown error was not recorded' }) });
    console.log(`  ${caught ? '✓' : '✗'} the error hook records page errors (self-test)`);
  })();
  await step('Week view', async () => {
    await click(view('Week'), 'the Week button');
    await until(`return document.querySelectorAll('.timegrid .tg-col').length === 7`, 'seven day columns');
  });
  await step('Day view', async () => {
    await click(view('Day'), 'the Day button');
    // Day view sets the calendars side by side: one lane per calendar.
    await until(`return document.querySelectorAll('.timegrid .tg-lane-head').length >= 1`, 'the side-by-side calendar lanes');
  });
  await step('Agenda (from the Upcoming heading)', async () => {
    await click(view('Month'), 'the Month button');
    await until(`return !!document.querySelector('.month-grid')`, 'the month grid');
    await click(`//button[contains(@class,'rail-title-btn')]`, 'the Upcoming heading');
    await until(`return document.querySelectorAll('.agenda-heading').length > 0`, 'agenda day headings');
    await click(view('Month'), 'the Month button');
    await until(`return !!document.querySelector('.month-grid')`, 'the month grid again');
  });
  await step('open an event, then close it', async () => {
    await click(`(//div[contains(@class,'month-grid')]//button[contains(@class,'pill')])[1]`, 'an event in the month');
    await until(`return !!document.querySelector('dialog.sheet[open]')`, 'the event dialog');
    await click(`//dialog[@open]//div[contains(@class,'sheet-foot')]//button[${text('Close')}]`, 'the Close button');
    await until(`return !document.querySelector('dialog.sheet[open]')`, 'the dialog to close');
  });
  await step('Rota Import: read the sample rota, import it, undo it', async () => {
    await click(nav('Rota Import'), 'Rota Import in the sidebar');
    await click(button('Try the sample rota'), 'Try the sample rota');
    await until(`return document.querySelectorAll('.rv-row').length > 0`, 'the review rows', 15_000);
    const importLabel = await exec(`return [...document.querySelectorAll('button')].map((b) => b.textContent.trim()).find((t) => /^Import \\d+ Shifts?$/.test(t)) || ''`);
    if (!importLabel) throw new Error('no Import button on the review');
    await click(button(importLabel), importLabel);
    await until(`return /Rota imported into/.test(document.body.textContent)`, 'the import to finish');
    await click(button('Undo import'), 'Undo import');
    await until(`return /Import undone/.test(document.body.textContent)`, 'the undo to finish');
  });
  await step('themes: Day, Night and System', async () => {
    await click(nav('Settings'), 'Settings in the sidebar');
    const group = `//div[@role='group' and @aria-label='Theme']`;
    await click(`${group}//button[${text('Day')}]`, 'Day');
    if ((await theme()) !== 'light') throw new Error(`Day gave theme ${await theme()}`);
    await click(`${group}//button[${text('Night')}]`, 'Night');
    if ((await theme()) !== 'dark') throw new Error(`Night gave theme ${await theme()}`);
    await click(`${group}//button[${text('System')}]`, 'System');
    const sys = await exec(`return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'`);
    if ((await theme()) !== sys) throw new Error(`System gave ${await theme()}, the OS prefers ${sys}`);
  });
  await step('DIAG: elements with a style attribute on Settings', async () => {
    const list = await exec(`return [...document.querySelectorAll('[style]')].map((e) => e.nodeName + ' ' + e.outerHTML.slice(0, 140));`);
    console.log('      DIAG style attributes: ' + list.length + '\n        ' + list.slice(0, 20).join('\n        '));
    const errs = await errorsSoFar();
    console.log('      DIAG errors so far: ' + errs.length + '\n        ' + errs.join('\n        '));
    await exec('window.__smokeErrors.length = 0; return true;');
  });
  await step('no page errors after a reload', async () => {
    await wd('POST', `/session/${id}/refresh`, {});
    await until(`return !!document.querySelector('.app[aria-busy="false"]')`, 'the app after reload', 20_000);
  });
  try {
    const png = await wd('GET', `/session/${id}/screenshot`);
    await mkdir(path.join(root, 'test-results'), { recursive: true });
    await writeFile(path.join(root, `test-results/smoke-${browserName}.png`), Buffer.from(png, 'base64'));
  } catch {
    // a screenshot is evidence only
  }
} catch (e) {
  failed = true;
  console.error(`could not run the smoke test: ${String(e.message ?? e)}`);
} finally {
  if (id) await wd('DELETE', `/session/${id}`).catch(() => {});
  server.close();
}
failed ||= steps.some((s) => !s.ok) || steps.length === 0;
const report = { ranAt: new Date().toISOString(), browser: session?.capabilities ? `${session.capabilities.browserName} ${session.capabilities.browserVersion}` : browserName, driver, passed: steps.filter((s) => s.ok).length, failed: steps.filter((s) => !s.ok).length, steps };
await mkdir(path.join(root, 'test-results'), { recursive: true });
await writeFile(path.join(root, 'test-results/safari-smoke.json'), JSON.stringify(report, null, 2));
console.log(`\n${report.passed} passed, ${report.failed} failed`);
process.exit(failed ? 1 : 0);
