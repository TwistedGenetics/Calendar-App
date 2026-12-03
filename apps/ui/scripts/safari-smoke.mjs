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
import { decodePng } from './visual-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (flag, fallback) => (process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : fallback);
const driver = arg('--driver', 'http://127.0.0.1:4444').replace(/\/$/, '');
const browserName = arg('--browser-name', 'safari');
const chromeBinary = arg('--chrome-binary', undefined);
const dist = path.resolve(arg('--dist', path.join(root, 'dist')));
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'";
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.otf': 'font/otf' };

/**
 * Records page errors, unhandled rejections, console.error and CSP violations (with directive,
 * target, sample and source) in window.__smokeErrors (idempotent).
 *
 * Known WebKit bug 327212 ("Every <select> triggers a CSP style-src-attr violation from its UA
 * shadow tree"; fixed upstream in 324283@main, not in Safari 27.2) is counted in
 * window.__smokeKnown instead, matched as narrowly as the evidence allows (Browsers run
 * 46879638219): effective directive style-src-attr, blocked URI 'inline', empty sample, and the
 * target a SELECT with no style attribute of its own (raised at React's createElement("select"),
 * app.js:8:87071 in that build). Every other violation still fails the run.
 */
const HOOK = `(() => {
  if (window.__smokeErrors) return;
  const errors = (window.__smokeErrors = []);
  const known = (window.__smokeKnown = []);
  const add = (kind, text) => errors.push(kind + ': ' + String(text).slice(0, 300));
  addEventListener('error', (e) => add('error', e.message || (e.target && e.target.src) || e.type), true);
  addEventListener('unhandledrejection', (e) => add('unhandledrejection', e.reason && e.reason.message ? e.reason.message : e.reason));
  addEventListener('securitypolicyviolation', (e) => {
    const t = e.target;
    const el = t && t.nodeType === 1 ? t.tagName + (t.id ? '#' + t.id : '') : '-';
    const where = (e.sourceFile || '-') + ':' + e.lineNumber + ':' + e.columnNumber;
    const directive = e.effectiveDirective || e.violatedDirective;
    if (directive === 'style-src-attr' && e.blockedURI === 'inline' && !e.sample && t && t.nodeType === 1 && t.tagName === 'SELECT' && !t.hasAttribute('style')) {
      known.push('WebKit bug 327212 (style-src-attr from <select>): ' + el + ' at ' + where);
      return;
    }
    add('csp', directive + ' ' + e.blockedURI + ' target=' + el + ' sample=' + JSON.stringify(e.sample || '') + ' at ' + where);
  });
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
const knownSoFar = () => exec('const k = (window.__smokeKnown || []).slice(); if (window.__smokeKnown) window.__smokeKnown.length = 0; return k;');

const steps = [];
async function step(name, fn) {
  const started = Date.now();
  try {
    await fn();
    await injectHook();
    const errors = await errorsSoFar();
    const known = await knownSoFar();
    if (errors.length) throw new Error(`page errors: ${errors.join(' | ')}`);
    steps.push({ name, ok: true, ms: Date.now() - started, ...(known.length ? { known } : {}) });
    console.log(`  ✓ ${name}`);
    for (const k of known) console.log(`      known: ${k}`);
  } catch (e) {
    steps.push({ name, ok: false, ms: Date.now() - started, error: String(e.message ?? e).split('\n')[0] });
    console.log(`  ✗ ${name}\n      ${String(e.message ?? e).split('\n')[0]}`);
  }
}
const view = (label) => `//div[@role='group' and @aria-label='Calendar view']//button[${text(label)}]`;
let knownBugStillThere = false;

/**
 * Right after a theme change (WebKit, Browsers run 46879638219: the text colour of the .app subtree
 * was the previous theme's for about a second, caused by the reduced-motion rule's 0.01 ms
 * transitions): the wordmark's computed colour, and that of its parent, equal the theme's --text at
 * once, and its painted pixels include that colour.
 */
async function wordmark(choice) {
  const now = await exec(`
    const hex = (c) => '#' + c.match(/\\d+/g).slice(0, 3).map((n) => Number(n).toString(16).padStart(2, '0')).join('');
    const probe = document.createElement('span');
    probe.style.color = getComputedStyle(document.documentElement).getPropertyValue('--text').trim();
    document.body.append(probe);
    const expected = hex(getComputedStyle(probe).color);
    probe.remove();
    return { expected, brandName: hex(getComputedStyle(document.querySelector('.brand-name')).color), inherited: hex(getComputedStyle(document.querySelector('.brand')).color) };`);
  if (now.inherited !== now.expected) throw new Error(`after "${choice}": .brand computed ${now.inherited}, the theme's --text is ${now.expected}`);
  if (now.brandName !== now.expected) throw new Error(`after "${choice}": .brand-name computed ${now.brandName}, the theme's --text is ${now.expected}`);
  const el = await find(`//span[contains(@class,'brand-name')]`, 'the wordmark');
  const png = decodePng(Buffer.from(await wd('GET', `/session/${id}/element/${el}/screenshot`), 'base64'));
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(now.expected.slice(i, i + 2), 16));
  let close = 0;
  for (let i = 0; i < png.data.length; i += 4) if (Math.abs(png.data[i] - r) + Math.abs(png.data[i + 1] - g) + Math.abs(png.data[i + 2] - b) <= 48) close++;
  if (close < 40) throw new Error(`after "${choice}": only ${close} wordmark pixels are painted near ${now.expected}`);
}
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
    // The known-bug exemption is narrow: an inline style attribute set by the page (here on a <div>)
    // is still a CSP failure, with its target recorded.
    await exec(`const d = document.createElement('div'); document.body.appendChild(d); d.setAttribute('style', 'color: red'); setTimeout(() => d.remove(), 500); return true;`);
    const csp = await until(`return (window.__smokeErrors || []).find((x) => x.startsWith('csp: style-src-attr') && x.includes('target=DIV')) || ''`, 'the hook to record the violation', 5000).catch(() => '');
    await exec('window.__smokeErrors && (window.__smokeErrors.length = 0); if (window.__smokeKnown) window.__smokeKnown.length = 0; return true;');
    steps.push({ name: 'an inline style set by the page still fails, with its target (self-test)', ok: !!csp, ms: 0, ...(csp ? {} : { error: 'a style-src-attr violation on a <div> was not recorded as an error' }) });
    console.log(`  ${csp ? '✓' : '✗'} an inline style set by the page still fails, with its target (self-test)${csp ? `\n      recorded: ${csp}` : ''}`);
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
  await step('themes: Day, Night and System; the wordmark is computed and painted in the theme colour at once', async () => {
    await click(nav('Settings'), 'Settings in the sidebar');
    const group = `//div[@role='group' and @aria-label='Theme']`;
    await click(`${group}//button[${text('Day')}]`, 'Day');
    if ((await theme()) !== 'light') throw new Error(`Day gave theme ${await theme()}`);
    await wordmark('Day');
    await click(`${group}//button[${text('Night')}]`, 'Night');
    if ((await theme()) !== 'dark') throw new Error(`Night gave theme ${await theme()}`);
    await wordmark('Night');
    await click(`${group}//button[${text('System')}]`, 'System');
    const sys = await exec(`return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'`);
    if ((await theme()) !== sys) throw new Error(`System gave ${await theme()}, the OS prefers ${sys}`);
    await wordmark('System');
  });
  await step('self-check of the known WebKit bug 327212: does a <select> still raise style-src-attr here?', async () => {
    await exec(`const s = document.createElement('select'); s.id = 'smoke-select-probe'; document.body.appendChild(s); setTimeout(() => s.remove(), 500); return true;`);
    await sleep(300);
    const k = await exec(`return (window.__smokeKnown || []).some((x) => x.includes('smoke-select-probe'));`);
    knownBugStillThere ||= k;
    console.log(`      ${k ? 'yes: bug 327212 is present in this browser; keep the exemption' : 'no: this browser does not raise it (in Safari: bug 327212 looks fixed, so the exemption can be removed)'}`);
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
const known = steps.flatMap((s) => s.known ?? []);
if (known.length) console.log(`\nknown WebKit bug 327212: ${known.length}, from <select> (not failures; every other violation fails)`);
const report = { ranAt: new Date().toISOString(), knownWebKitBug327212: { count: known.length, stillPresent: knownBugStillThere }, browser: session?.capabilities ? `${session.capabilities.browserName} ${session.capabilities.browserVersion}` : browserName, driver, passed: steps.filter((s) => s.ok).length, failed: steps.filter((s) => !s.ok).length, steps };
await mkdir(path.join(root, 'test-results'), { recursive: true });
await writeFile(path.join(root, 'test-results/safari-smoke.json'), JSON.stringify(report, null, 2));
console.log(`\n${report.passed} passed, ${report.failed} failed`);
process.exit(failed ? 1 : 0);
