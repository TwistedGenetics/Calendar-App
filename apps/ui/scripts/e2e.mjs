// End-to-end checks + screenshot capture for the UI prototype.
//   npm run build && npm run test:e2e        -> runs interaction checks
//   npm run build && npm run screenshots     -> also writes docs/ui/screenshots/*.png
// The clock is frozen at Tue 1 Dec 2026 10:30 Europe/London so output is reproducible.
// The bundle is served with a strict Content-Security-Policy (no 'unsafe-inline', no
// style hash), as the desktop shell does, to prove the static token stylesheet
// (platform-002) works: any violation fails the "no console errors" checks.
//
// Browsers (ISS-061): `--browser chromium` (default; the visual baseline's renderer) or
// `--browser webkit` (Playwright WebKit: the functional and accessibility checks only, since
// the approved screens were rendered by Chromium). WebKit must be installed
// (`npx playwright install webkit`); without it the run stops with exit code 2.
// Accessibility (ISS-061, scripts/a11y-lib.mjs) runs in both; `--no-a11y` skips it.
import { chromium, webkit } from 'playwright';
import * as esbuild from 'esbuild';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { copyFile, readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHANNEL_THRESHOLD, MAX_DIFF_RATIO, comparePng, decodePng, encodePng } from './visual-lib.mjs';
import { auditContrast, auditMotion, auditNames, auditStructure, contrastOfHex, focusInfo, pixelBackground } from './a11y-lib.mjs';
import { buildOptions } from './build.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
// UI screenshots live with the repository docs (Phase 1 evidence stays frozen in docs/phase-1/).
const shotsDir = path.resolve(root, '../../docs/ui/screenshots');
const argValue = (flag) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const browserName = argValue('--browser') ?? 'chromium';
if (!['chromium', 'webkit'].includes(browserName)) {
  console.error(`--browser must be chromium or webkit (got "${browserName}")`);
  process.exit(2);
}
const onChromium = browserName === 'chromium';
const takeShots = onChromium && process.argv.includes('--screenshots');
const runA11y = !process.argv.includes('--no-a11y');
// Visual regression (docs/ui/VISUAL-REGRESSION.md): every screenshot step is compared
// with the approved baseline. A pending proposal in docs/ui/baseline-proposals/ is
// accepted instead (reported as "proposal") unless --strict-visual is given.
const approvedDir = path.resolve(root, '../../docs/design/approved');
const proposalsDir = path.resolve(root, '../../docs/ui/baseline-proposals');
const visualOut = path.join(root, 'test-results/visual');
// The approved screens were rendered by Chromium: other engines run the functional checks only.
const runVisual = onChromium && !process.argv.includes('--no-visual');
const strictVisual = process.argv.includes('--strict-visual');
const FIXED_NOW = new Date('2026-12-01T10:30:00Z'); // GMT in December, so 10:30 London time
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'";

if (!existsSync(path.join(dist, 'index.html'))) {
  console.error('dist/ missing - run `npm run build` first.');
  process.exit(1);
}

// ISS-028: a TEST build of the app with a fake on-device OCR engine (tests/e2e/ocr-entry.ts),
// built here into test-results/ and served only by this script under /__e2e-ocr/. The shipped
// dist/ bundle is never changed, and a check below proves it contains no test hook.
// A second test build (tests/e2e/states-entry.tsx, ISS-058) renders account states that need a
// protected platform storage and resumable server sessions, for baseline proposals.
const testBuilds = { '/__e2e-ocr': ['tests/e2e/ocr-entry.ts', 'test-results/e2e-ocr'], '/__e2e-states': ['tests/e2e/states-entry.tsx', 'test-results/e2e-states'] };
for (const [entry, out] of Object.values(testBuilds)) {
  const dir = path.join(root, out);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await esbuild.build(buildOptions({ entryPoints: [path.join(root, entry)], outdir: dir, logLevel: 'warning' }));
  await copyFile(path.join(dist, 'index.html'), path.join(dir, 'index.html'));
}
const ocrDist = path.join(root, testBuilds['/__e2e-ocr'][1]);
// ISS-050: the OCR test build is laid out as the PWA and desktop OCR builds are: the shell's
// meta tag and the REAL rota-ocr-worker.js (bundled from @synclife/rota-import as
// packages/rota-import/scripts/bundle-worker.ts does) in ./ocr/, so photos are prepared in
// that worker. The vendored Tesseract files are not copied: the fake engine never loads them.
await mkdir(path.join(ocrDist, 'ocr'), { recursive: true });
await esbuild.build({
  entryPoints: [path.resolve(root, '../../packages/rota-import/src/engines/tesseract-worker.ts')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  logLevel: 'warning',
  outfile: path.join(ocrDist, 'ocr', 'rota-ocr-worker.js'),
  tsconfig: path.resolve(root, '../../tsconfig.json'),
});
{
  const html = await readFile(path.join(ocrDist, 'index.html'), 'utf8');
  const meta = '<meta name="synclife-ocr" content="version=1; path=./ocr/; builds=simd">';
  if (!html.includes('</head>')) throw new Error('index.html has no </head>');
  await writeFile(path.join(ocrDist, 'index.html'), html.replace('</head>', `  ${meta}\n  </head>`));
}
// As the PWA and desktop OCR builds: workers only from the app's own origin.
const OCR_CSP = `${CSP}; worker-src 'self'`;
// WebKit only: for every screenshot Playwright's WebKit driver appends its own <style>body {}</style>
// to sync animations (playwright-core screenshotter, shouldToggleStyleSheetToSyncAnimations; no
// option turns it off), and WebKit applies the page's CSP to it. So the one check that needs painted
// pixels in WebKit takes them from the same shipped bundle served under /__e2e-paint/, whose CSP
// allows exactly that stylesheet by its hash and nothing else. The main pages stay strict.
const PLAYWRIGHT_SYNC_STYLE = 'body {}';
const PAINT_CSP = CSP.replace("style-src 'self'", `style-src 'self' 'sha256-${createHash('sha256').update(PLAYWRIGHT_SYNC_STYLE).digest('base64')}'`);
const paintOnSecondPage = !onChromium || process.env.E2E_PAINT_PAGE === '1';

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.otf': 'font/otf' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  // ISS-032: a "household server" on this origin that answers every request with a server error.
  if (url.pathname.startsWith('/__e2e/http-500/')) return res.writeHead(500, { 'content-type': 'text/plain' }).end('Internal error');
  const paint = url.pathname.startsWith('/__e2e-paint/');
  const prefix = paint ? '/__e2e-paint' : Object.keys(testBuilds).find((p) => url.pathname === p || url.pathname.startsWith(`${p}/`));
  const dir = prefix && !paint ? path.join(root, testBuilds[prefix][1]) : dist;
  const rel = prefix ? url.pathname.slice(prefix.length) || '/' : url.pathname;
  const file = path.join(dir, rel === '/' ? 'index.html' : path.normalize(rel));
  if (!file.startsWith(dir)) return res.writeHead(403).end();
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'content-security-policy': prefix === '/__e2e-ocr' ? OCR_CSP : paint ? PAINT_CSP : CSP }).end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

// ISS-054: `--no-system-inter` runs the browser with a fontconfig that leaves the system's Inter
// out (DejaVu and Liberation stay), to prove the screens are drawn with the Inter files the app
// ships: the visual comparison must still match. A check below proves Inter really is unavailable.
const noSystemInter = process.argv.includes('--no-system-inter');
let browserEnv = process.env;
if (noSystemInter) {
  const conf = path.join(root, 'test-results/fonts-without-inter.conf');
  await mkdir(path.dirname(conf), { recursive: true });
  // The system's own configuration (so every other font and rendering setting is as usual), minus Inter.
  await writeFile(conf, `<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig>\n  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>\n  <selectfont><rejectfont><glob>*/inter/*</glob><pattern><patelt name="family"><string>Inter</string></patelt></pattern><pattern><patelt name="family"><string>Inter Display</string></patelt></pattern></rejectfont></selectfont>\n</fontconfig>\n`);
  browserEnv = { ...process.env, FONTCONFIG_FILE: conf };
}
async function launch() {
  if (browserName === 'webkit') {
    try {
      return await webkit.launch();
    } catch (err) {
      console.error(
        `\nPlaywright WebKit is not available here, so the WebKit run cannot start.\n` +
          `  Install it with \`npx playwright install --with-deps webkit\` (needs the network), then run\n` +
          `  \`node apps/ui/scripts/e2e.mjs --browser webkit\` again.\n` +
          `  Playwright said: ${String(err?.message ?? err).split('\n')[0]}\n`,
      );
      server.close();
      process.exit(2);
    }
  }
  try {
    return await chromium.launch({ env: browserEnv });
  } catch {
    return await chromium.launch({ executablePath: '/usr/bin/google-chrome', env: browserEnv });
  }
}
console.log(`Browser: ${browserName}${onChromium ? '' : ' (functional and accessibility checks; visual comparison is Chromium-only)'}`);
const browser = await launch();

const results = [];
const shots = [];
let failures = 0;

async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures++;
    results.push({ name, ok: false, error: String(err?.message ?? err).split('\n')[0] });
    console.log(`  ✗ ${name}\n      ${String(err?.message ?? err).split('\n')[0]}`);
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function newPage({ width, height, scheme, mobile = false, frame = true, at = '/' }) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: mobile ? 2 : 1,
    isMobile: mobile,
    hasTouch: mobile,
    colorScheme: scheme,
    locale: 'en-GB',
    timezoneId: 'Europe/London',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const errors = [];
  // Console errors a check provokes on purpose (for example a server address the page's CSP blocks).
  // Matched against the message and the URL it refers to; anything else still fails the run.
  const expected = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = `${m.text()} ${m.location()?.url ?? ''}`;
    if (!expected.some((re) => re.test(text))) errors.push(`console: ${text}`);
  });
  await page.clock.setFixedTime(FIXED_NOW);
  await page.goto(`${base}${at}${frame && !mobile ? '?frame=mac' : ''}#/calendar/month`);
  // Calendar data arrives asynchronously from the repository adapter; the shell is aria-busy until then.
  await page.waitForSelector('.app[aria-busy="false"]');
  return { page, context, errors, expected };
}

const visual = [];

async function readIf(file) {
  return existsSync(file) ? readFile(file) : null;
}

/** Compares one capture with the approved baseline (or a pending proposal) and records a check. */
async function compareVisual(name, png) {
  const approved = await readIf(path.join(approvedDir, `${name}.png`));
  const proposal = await readIf(path.join(proposalsDir, `${name}.png`));
  if (!approved && !proposal) {
    visual.push({ name, status: 'no-baseline' });
    // New screens: keep the render so a baseline proposal can be reviewed.
    await mkdir(visualOut, { recursive: true });
    await writeFile(path.join(visualOut, `${name}.actual.png`), png);
    return;
  }
  const vsApproved = approved ? comparePng(png, approved) : null;
  const vsProposal = !vsApproved?.pass && proposal ? comparePng(png, proposal) : null;
  const status = vsApproved?.pass ? 'match' : vsProposal?.pass ? 'proposal' : 'fail';
  const best = status === 'proposal' ? vsProposal : (vsApproved ?? vsProposal);
  visual.push({ name, status, against: status === 'proposal' || !approved ? 'proposal' : 'approved', diffPixels: best.diffPixels, ratio: Number(best.ratio.toFixed(6)), maxDelta: best.maxDelta, sizeMismatch: best.sizeMismatch });
  if (status === 'fail') {
    await mkdir(visualOut, { recursive: true });
    await writeFile(path.join(visualOut, `${name}.actual.png`), png);
    if (best.diffImage) await writeFile(path.join(visualOut, `${name}.diff.png`), best.diffImage);
  }
  await check(`visual: ${name} matches the ${approved ? 'approved baseline' : 'baseline proposal'}`, async () => {
    if (status === 'proposal' && strictVisual) throw new Error(`differs from the approved baseline (${vsApproved.diffPixels} px); matches the pending proposal`);
    assert(status !== 'fail', best.sizeMismatch ? `size ${best.actualSize}, baseline ${best.expectedSize}` : `${best.diffPixels} pixels differ (${(best.ratio * 100).toFixed(3)}%, allowed ${(MAX_DIFF_RATIO * 100).toFixed(3)}%); see test-results/visual/${name}.diff.png`);
  });
}

/** ISS-054: the bundled faces each screen actually used ("Inter 601 799", ...), over the whole run. */
const facesUsed = new Set();
async function noteFaces(page) {
  const used = await page.evaluate(() => [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family.replace(/["']/g, '')} ${f.weight}`)).catch(() => []);
  for (const f of used) facesUsed.add(f);
}
async function shot(page, name) {
  await noteFaces(page);
  if (!takeShots && !runVisual) {
    if (runA11y) {
      // The same settling as before a capture (a theme or route change applies on the next frames).
      await page.waitForTimeout(120);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await auditScreen(page, name, null);
    }
    return;
  }
  await page.waitForTimeout(120);
  // Toasts are transient confirmations from earlier test steps; keep them out of the reference
  // images. Hidden through the CSSOM: Playwright's `style` option injects a <style>, which the
  // strict CSP blocks.
  await page.evaluate(async () => {
    document.querySelectorAll('.toast').forEach((t) => (t.style.visibility = 'hidden'));
    // A rule in the app's own stylesheet (CSSOM insertRule is allowed by the strict CSP)
    // also covers a toast that is rendered while the capture is in progress.
    const sheet = [...document.styleSheets].find((s) => s.href?.endsWith('app.css'));
    // display:none (not just visibility) so the compositor drops the toast's layer: with
    // visibility alone, a partly painted toast could survive in the capture.
    if (sheet) window.__synclifeToastRule = sheet.cssRules[sheet.insertRule('.toast { display: none !important; }', sheet.cssRules.length)];
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const png = await page.screenshot();
  if (process.env.SYNCLIFE_DEBUG_TOASTS) console.log('    toasts at capture:', name, JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => `${getComputedStyle(t).visibility}:${t.textContent}`))));
  await page.evaluate(() => {
    const rule = window.__synclifeToastRule;
    const sheet = rule?.parentStyleSheet;
    if (sheet) sheet.deleteRule([...sheet.cssRules].indexOf(rule));
    window.__synclifeToastRule = undefined;
  });
  if (takeShots) {
    const file = path.join(shotsDir, `${name}.png`);
    await writeFile(file, png);
    shots.push(path.relative(root, file));
  }
  if (runVisual) await compareVisual(name, png);
  // After the capture, so the audits can never change a pixel of it.
  if (runA11y) await auditScreen(page, name, png);
}

// ---------------------------------------------------------------- accessibility (ISS-061)
// Known findings: reported, not failing (each with its reason). Anything not listed fails.
const knownA11y = JSON.parse(await readFile(path.join(root, 'scripts/a11y-known.json'), 'utf8'));
const a11yReport = { browser: browserName, screens: {}, keyboard: [], reflow: [] };
const known = (kind, screen, f) =>
  knownA11y[kind]?.find((k) => new RegExp(k.screens).test(screen) && (k.selector === undefined || f.selector?.startsWith(k.selector)) && (k.fg === undefined || k.fg === f.fg) && (k.bg === undefined || k.bg === f.bg));

/** Names, landmarks and headings, reduced motion and AA contrast of one approved screen. */
async function auditScreen(page, name, png) {
  const names = await auditNames(page);
  const structure = await auditStructure(page);
  const motion = await auditMotion(page);
  const contrast = await auditContrast(page);
  for (const f of contrast.failures) {
    if (png && onChromium) {
      f.pixelBg = pixelBackground(png, f.box, decodePng);
      f.pixelRatio = contrastOfHex(f.fg.slice(0, 7), f.pixelBg);
    }
    const k = known('contrast', name, f);
    if (k) f.known = k.reason;
  }
  a11yReport.screens[name] = { names, structure, motion, contrast };
  await check(`a11y: ${name}: names, landmarks and headings, reduced motion`, async () => {
    const problems = [
      ...names.unnamed.map((l) => `unnamed ${l}${names.candidates.length ? ` (${names.candidates.slice(0, 3).join('; ')})` : ''}`),
      ...structure.issues.filter((i) => !known('structure', name, { selector: i })),
      ...(motion.reduce ? motion.moving.map((m) => `moves under reduced motion: ${m}`) : ['prefers-reduced-motion: reduce is not in effect']),
    ];
    assert(problems.length === 0, problems.join(' | '));
  });
  await check(`a11y: ${name}: text contrast meets WCAG AA (${contrast.checked} text nodes)`, async () => {
    const unknown = contrast.failures.filter((f) => !f.known);
    assert(unknown.length === 0, unknown.map((f) => `${f.selector} "${f.text}" ${f.ratio}:1 < ${f.required}:1 (${f.fg} on ${f.bg}${f.pixelBg ? `; pixels ${f.pixelBg} ${f.pixelRatio}:1` : ''})`).join(' | '));
  });
}

async function nav(page, label) {
  await page.locator('.sidebar .nav-item', { hasText: label }).click();
}
async function mnav(page, label) {
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: label, exact: true }).click();
}
async function setView(page, label) {
  await page.getByRole('group', { name: 'Calendar view' }).getByRole('button', { name: label, exact: true }).click();
}
async function viewAs(page, name, mobile = false) {
  if (mobile) await mnav(page, 'Settings');
  else await nav(page, 'Settings');
  await page.getByRole('group', { name: 'Viewing as' }).getByRole('button', { name }).click();
}
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const cellTexts = (page, date) => page.locator(`.day-cell[data-date="${date}"] .pill`).allInnerTexts();

if (takeShots) await mkdir(shotsDir, { recursive: true });
if (runVisual) await rm(visualOut, { recursive: true, force: true });

// ---------------------------------------------------------------- Desktop
for (const scheme of ['dark', 'light']) {
  console.log(`\nDesktop 1440x900 (${scheme})`);
  const { page, context, errors } = await newPage({ width: 1440, height: 900, scheme });
  const p = `desktop-${scheme}`;

  await check(`[${scheme}] month view renders Monday-first December 2026`, async () => {
    const title = await page.locator('.period-title').innerText();
    assert(title === 'December 2026', `title was "${title}"`);
    const heads = await page.locator('.month-head div').allTextContents();
    assert(heads[0] === 'Mon' && heads[6] === 'Sun', `weekday header ${heads.join(',')}`);
    assert((await page.locator('.day-cell.today').count()) === 1, 'exactly one today cell');
    assert((await page.locator('.day-cell.today').getAttribute('data-date')) === '2026-12-01', 'today is 1 Dec');
    assert((await page.getByRole('group', { name: 'Calendar view' }).getByRole('button', { name: 'Month', pressed: true }).count()) === 1, 'Month segment pressed');
  });
  await check(`[${scheme}] December matches the mockup: filled two-line blocks, OFF days, empty outside days`, async () => {
    const one = await cellTexts(page, '2026-12-01');
    assert(one[0]?.replace(/\s+/g, ' ') === 'Jamie – Day 08:00 – 16:00', `1 Dec: ${one.join(' | ')}`);
    assert((await cellTexts(page, '2026-12-06'))[0]?.replace(/\s+/g, ' ') === 'Family Cinema 19:00', '6 Dec cinema');
    assert((await cellTexts(page, '2026-12-14')).join('|') === 'Sam – OFF', '14 Dec OFF');
    assert((await cellTexts(page, '2026-12-31'))[0]?.replace(/\s+/g, ' ') === 'Family NYE @ Home', '31 Dec');
    assert((await page.locator('.day-cell.outside .pill').count()) === 0, 'outside days have no events');
    const bg = await page.locator('.day-cell[data-date="2026-12-01"] .pill').first().evaluate((el) => getComputedStyle(el).backgroundColor);
    assert(bg === 'rgb(8, 102, 238)', `Jamie fill ${bg}`);
  });
  await check(`[${scheme}] title bar, sidebar and header follow the mockup`, async () => {
    assert((await page.locator('.titlebar-title').innerText()).trim() === 'SYNC LIFE', 'title bar');
    assert((await page.locator('.titlebar-title svg').count()) === 1, 'app icon in the title bar');
    const navs = await page.locator('.sidebar .nav-item').allInnerTexts();
    assert(navs.join('|') === 'Calendar|Together Time|Rota Import|Availability|Settings', navs.join('|'));
    assert((await page.locator('.sidebar input[type=search]').count()) === 0, 'no sidebar search');
    assert((await page.locator('.sidebar').getByRole('group', { name: /demo user/i }).count()) === 0, 'no demo-user switch');
    for (const name of ['New Event', 'Scan Rota', 'Search events']) assert(await page.getByRole('button', { name, exact: true }).isVisible(), name);
    assert((await page.locator('.tb-dot').count()) === 1, 'bell has a red dot');
  });
  await check(`[${scheme}] three calendars with ownership subtitles and access`, async () => {
    const names = await page.locator('.cal-toggle-name').allInnerTexts();
    assert(names.join('|') === 'Jamie Work|Sam Work|Family', names.join('|'));
    const meta = await page.locator('.cal-toggle-meta').allTextContents();
    assert(/^Owned by Jamie\. You: Owner$/.test(meta[0]) && /^Owned by Sam\. You: View only$/.test(meta[1]) && /^Shared \(Jamie & Sam\)\. You: Can edit$/.test(meta[2]), meta.join(' / '));
  });
  await check(`[${scheme}] right rail: Upcoming (Next 7 Days) as in the mockup, Together Time card, no stat tiles`, async () => {
    assert(/Upcoming\s*\(Next 7 Days\)/.test(await page.locator('#up-title').innerText()), 'Upcoming heading');
    const items = await page.locator('.up-item .title').allInnerTexts();
    assert(items.join('|') === 'Jamie – Day Shift|Sam – Late Shift|Jamie – Day Shift|Family – Cinema', items.join('|'));
    const dates = await page.locator('.up-date').allInnerTexts();
    assert(dates.join('|') === 'Tue 1 Dec|Thu 3 Dec|Fri 4 Dec|Sun 6 Dec', dates.join('|'));
    assert(await page.locator('#tt-title').isVisible(), 'Together Time');
    assert(/Next shared availability/.test(await page.locator('.tt-card').innerText()), 'subtitle');
    assert((await page.locator('.stat').count()) === 0, 'no stat tiles');
  });
  await check(`[${scheme}] Together Time suggestion comes from the engine and Find Next cycles it`, async () => {
    const slot = page.locator('.tt-card .tt-slot');
    assert(/Tue 1 Dec\s*16:30 – 22:30 \(6 h\)/.test(await slot.innerText()), await slot.innerText());
    assert((await page.locator('.day-cell[data-date="2026-12-01"] .tt-block').innerText()).replace(/\s+/g, ' ') === 'Together Time 16:30 – 22:30', 'month block');
    await page.getByRole('button', { name: 'Find Next Together Time' }).click();
    assert(/Wed 2 Dec\s*08:00 – 22:30/.test(await slot.innerText()), await slot.innerText());
    assert((await page.locator('.day-cell[data-date="2026-12-02"] .tt-block').count()) === 1, 'block moved to 2 Dec');
    assert((await page.locator('.day-cell[data-date="2026-12-01"] .tt-block').count()) === 0, 'and left 1 Dec');
  });
  await page.getByRole('button', { name: 'Find Next Together Time' }).click();
  for (let i = 0; i < 40 && !(await page.locator('.tt-card .tt-slot', { hasText: 'Tue 1 Dec' }).count()); i++) {
    await page.getByRole('button', { name: 'Find Next Together Time' }).click();
  }
  await check(`[${scheme}] Find Next wraps back to the first window at the end of the known rota`, async () => {
    assert(/Tue 1 Dec/.test(await page.locator('.tt-card .tt-slot').innerText()), 'back to today');
  });
  await page.mouse.move(0, 0);
  await shot(page, `${p}-01-month`);

  await check(`[${scheme}] calendar filter hides Sam Work events`, async () => {
    const before = await page.locator('.month-grid .pill').count();
    await page.locator('.cal-toggle', { hasText: 'Sam Work' }).locator('input').click();
    const after = await page.locator('.month-grid .pill').count();
    await page.locator('.cal-toggle', { hasText: 'Sam Work' }).locator('input').click();
    assert(after < before, `pills ${before} -> ${after}`);
  });

  await check(`[${scheme}] keyboard: arrow keys move the selected day`, async () => {
    await page.locator('.day-cell.selected').focus();
    await page.keyboard.press('ArrowRight');
    const sel = await page.locator('.day-cell.selected').getAttribute('data-date');
    await page.keyboard.press('ArrowLeft');
    assert(sel === '2026-12-02', `selected ${sel}`);
  });

  await check(`[${scheme}] notifications: sample list opens from the bell and clears the dot`, async () => {
    await page.getByRole('button', { name: /^Notifications/ }).click();
    const pop = page.getByRole('dialog', { name: 'Notifications' });
    assert((await pop.locator('.notif-item').count()) === 3, 'three samples');
    assert((await page.locator('.tb-dot').count()) === 0, 'dot cleared');
  });
  await shot(page, `${p}-02-notifications`);
  await page.keyboard.press('Escape');

  await check(`[${scheme}] permissions: Jamie cannot edit Sam's shift`, async () => {
    await page.locator('.month-grid .pill', { hasText: 'Sam – Late' }).first().click();
    await page.waitForSelector('dialog.sheet[open]');
    assert((await page.locator('#sheet-title').innerText()) === 'Sam – Late Shift', 'mockup wording in the title');
    const banner = await page.locator('.perm-banner').innerText();
    assert(/View only/.test(banner), banner);
    assert(await page.getByRole('button', { name: 'Edit', exact: true }).isDisabled(), 'Edit disabled');
    assert(await page.getByRole('button', { name: 'Delete', exact: true }).isDisabled(), 'Delete disabled');
  });
  await shot(page, `${p}-05-event-readonly`);
  await page.keyboard.press('Escape');

  await check(`[${scheme}] new event: validation then save to Family`, async () => {
    await page.getByRole('button', { name: 'New Event' }).click();
    await page.waitForSelector('dialog.sheet[open]');
    const opts = await page.locator('dialog select option').evaluateAll((os) => os.map((o) => `${o.textContent}:${o.disabled}`));
    assert(opts.some((o) => o.startsWith('Sam Work (view only):true')), opts.join(','));
    await page.getByRole('button', { name: 'Add event' }).click();
    assert(await page.getByText('Give the event a title.').isVisible(), 'title validation shown');
    await page.getByLabel('Title').fill('Prototype test dinner');
    await page.getByLabel('Starts (24-hour)').fill('19:00');
    await page.getByLabel('Ends (24-hour)').fill('19:00');
    await page.getByRole('button', { name: 'Add event' }).click();
    assert(await page.getByText('End must follow start.').isVisible(), 'end-after-start validation');
    await page.getByLabel('Ends (24-hour)').fill('21:00');
    await page.getByRole('button', { name: 'Add event' }).click();
    await page.waitForSelector('dialog.sheet:not([open])', { state: 'attached' });
    assert(await page.getByRole('status').filter({ hasText: 'Added “Prototype test dinner” in Family' }).isVisible(), 'confirmation toast');
    assert((await cellTexts(page, '2026-12-01')).some((t) => /Prototype test dinner 19:00/.test(t.replace(/\s+/g, ' '))), 'shown in the month');
  });

  await check(`[${scheme}] search opens from the header and shows results in the Agenda`, async () => {
    await page.getByRole('button', { name: 'Search events' }).click();
    await page.locator('[data-shortcut="search"]').fill('cinema');
    const titles = await page.locator('.event-row .title').allInnerTexts();
    assert(titles.length >= 1 && titles.every((t) => /cinema/i.test(t)), titles.join(','));
    assert(/Showing events matching/.test(await page.locator('.agenda-status').innerText()), 'status line');
  });
  await shot(page, `${p}-13-search`);
  await check(`[${scheme}] closing search returns to the previous view`, async () => {
    await page.getByRole('button', { name: 'Close search' }).click();
    assert((await page.locator('.period-title').innerText()) === 'December 2026', 'back to Month');
    await page.keyboard.press('/');
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-shortcut') === 'search', null, { timeout: 3000 });
    await page.keyboard.press('Escape');
  });

  if (scheme === 'dark') {
    await check(`[${scheme}] event date is typed day-first (DD/MM/YYYY) and read back in words`, async () => {
      await page.getByRole('button', { name: 'New Event' }).click();
      await page.waitForSelector('dialog.sheet[open]');
      const date = page.getByLabel('Date (DD/MM/YYYY)');
      const check = page.locator('#editor-date-check');
      assert((await date.inputValue()) === '01/12/2026', await date.inputValue());
      assert(/^Tuesday,? 1 December 2026$/.test(await check.innerText()), await check.innerText());
      await date.fill('7/12/2026');
      assert(/^Monday,? 7 December 2026$/.test(await check.innerText()), await check.innerText());
      await page.getByLabel('Title').fill('Date entry check');
      await date.fill('31/02/2026');
      await page.getByRole('button', { name: 'Add event' }).click();
      assert(/Enter a real date as DD\/MM\/YYYY/.test(await check.innerText()), await check.innerText());
      await page.keyboard.press('Escape');
      await page.waitForSelector('dialog.sheet:not([open])', { state: 'attached' });
    });
  }

  await setView(page, 'Week');
  await check(`[${scheme}] week view shows Mon 30 Nov - Sun 6 Dec`, async () => {
    const title = await page.locator('.period-title').innerText();
    assert(title.includes('30 Nov') && title.includes('6 Dec 2026'), title);
    assert((await page.locator('.tg-event').count()) >= 5, 'timed events drawn');
    assert(await page.locator('.now-line').isVisible(), 'current-time line visible');
    const bg = await page.locator('.tg-event').first().evaluate((el) => getComputedStyle(el).color);
    assert(bg === 'rgb(255, 255, 255)', `white text on filled events: ${bg}`);
  });
  await shot(page, `${p}-03-week`);

  if (scheme === 'dark') {
    await check(`[${scheme}] keyboard: arrow keys move between time slots and events in Week view`, async () => {
      const slot = page.locator('.tg-slot');
      await slot.focus();
      assert(/^Tuesday,? 1 December, 09:00 to 09:30/.test(await slot.getAttribute('aria-label')), await slot.getAttribute('aria-label'));
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowRight');
      const label = await slot.getAttribute('aria-label');
      assert(/^Wednesday,? 2 December, 10:00 to 10:30/.test(label), label);
      assert(await slot.evaluate((el) => el === document.activeElement), 'focus stays on the slot');
      await page.keyboard.press('Enter');
      await page.waitForSelector('dialog.sheet[open]');
      assert((await page.getByLabel('Starts (24-hour)').inputValue()) === '10:00', 'start time prefilled');
      assert((await page.getByLabel('Date (DD/MM/YYYY)').inputValue()) === '02/12/2026', 'date prefilled');
      await page.keyboard.press('Escape');
      await page.waitForSelector('dialog.sheet:not([open])', { state: 'attached' });
      const where = () =>
        page.evaluate(() => {
          const a = document.activeElement;
          return { event: !!a?.classList.contains('tg-event'), col: [...document.querySelectorAll('.tg-col')].indexOf(a?.closest('.tg-col')), label: a?.getAttribute('aria-label') ?? '' };
        });
      // Tuesday has Jamie's Day shift and the dinner added above.
      await page.locator('.tg-col').nth(1).locator('.tg-event').first().focus();
      const start = await where();
      await page.keyboard.press('ArrowDown');
      const down = await where();
      assert(down.event && down.col === 1 && down.label !== start.label, `next event the same day: ${JSON.stringify(down)}`);
      await page.keyboard.press('ArrowRight');
      const right = await where();
      assert(right.event && right.col === 3, `nearest event in the next day that has one (Thu): ${JSON.stringify(right)}`);
    });
  }

  await setView(page, 'Day');
  await check(`[${scheme}] day view shows side-by-side calendar lanes`, async () => {
    const lanes = await page.locator('.tg-lane-head .name').allInnerTexts();
    assert(lanes.join('|') === 'Jamie Work|Sam Work|Family', lanes.join('|'));
  });
  await shot(page, `${p}-04-day`);

  await setView(page, 'Month');
  await check(`[${scheme}] "Upcoming (Next 7 Days)" opens the Agenda with filled cards`, async () => {
    await page.locator('#up-title button').click();
    assert((await page.locator('.period-title').innerText()) === 'Agenda', 'Agenda view');
    assert((await page.locator('.agenda-day').count()) >= 10, 'agenda days');
    assert((await page.locator('.agenda-day.today').count()) === 1, 'today group');
    assert(/^Today\s*•\s*Tue 1 Dec$/.test(await page.locator('.agenda-day.today .agenda-heading').innerText()), 'today heading');
    const first = await page.locator('.event-row .title').first().innerText();
    assert(first === 'Jamie – Day Shift', first);
  });
  await shot(page, `${p}-06-agenda`);
  await setView(page, 'Month');

  await nav(page, 'Together Time');
  await check(`[${scheme}] Together Time: 14-day timeline; days after Sam's rota are unknown, not free`, async () => {
    assert((await page.locator('.tl-row').count()) === 14, 'fourteen rows');
    assert((await page.locator('.tl-unknown').count()) === 0, 'all known this fortnight');
    assert(await page.locator('#best-title').isVisible(), 'longest windows');
  });
  await shot(page, `${p}-07-together`);
  await check(`[${scheme}] paging forward reaches the unknown days from Mon 4 Jan`, async () => {
    await page.getByRole('button', { name: 'Next 14 days' }).click();
    await page.getByRole('button', { name: 'Next 14 days' }).click();
    const unknown = await page.locator('.tl-unknown').count();
    assert(unknown === 8, `29 Dec - 11 Jan: 4 Jan onwards unknown, got ${unknown}`);
    assert(/Sam’s rota isn’t known/.test(await page.locator('.notice.warn').innerText()), 'explained');
  });

  await nav(page, 'Availability');
  await check(`[${scheme}] Availability: week strips per partner with the mockup's legend`, async () => {
    assert(/This Week/.test(await page.locator('.week-select').innerText()), 'week selector');
    assert((await page.locator('ul.strip').count()) === 2, 'two partners');
    assert((await page.locator('ul.strip .seg').count()) === 14, 'seven segments each');
    const legend = await page.locator('.legend-row li').allInnerTexts();
    assert(legend.slice(0, 3).join('|') === 'Both available|One busy|Both busy', legend.join('|'));
    assert(/Tue 1 Dec/.test(await page.locator('.suggested .tt-slot').innerText()), 'suggestion');
  });
  await shot(page, `${p}-08-availability`);
  await check(`[${scheme}] Find Next Slot moves on; weeks past Sam's rota show as unknown`, async () => {
    const before = await page.locator('.suggested .tt-slot').innerText();
    await page.getByRole('button', { name: 'Find Next Slot' }).click();
    const after = await page.locator('.suggested .tt-slot').innerText();
    assert(after !== before, `moved on: ${before} -> ${after}`);
    for (let i = 0; i < 5; i++) await page.getByRole('button', { name: 'Next week' }).click();
    assert((await page.locator('ul.strip .seg-unknown').count()) === 14, 'w/c 4 Jan unknown for both rows');
    assert(/isn’t known after Sun 3 Jan/.test(await page.locator('.suggested').innerText()), 'no suggestion, explained');
    for (let i = 0; i < 5; i++) await page.getByRole('button', { name: 'Previous week' }).click();
  });

  await nav(page, 'Rota Import');
  await check(`[${scheme}] rota import: camera viewfinder with photo, file and sample`, async () => {
    assert(await page.getByRole('button', { name: 'Take photo' }).isVisible(), 'camera button');
    assert(await page.getByRole('button', { name: 'Choose file' }).isVisible(), 'file button');
    assert((await page.locator('.vf-corner').count()) === 4, 'corner brackets');
    assert((await page.locator('input[type=file]').count()) === 0, 'no file inputs of its own: PlatformServices picks files');
  });
  await shot(page, `${p}-09-rota-upload`);

  await check(`[${scheme}] files come from PlatformServices: images and PDF accepted, other types refused`, async () => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Choose file' }).click()]);
    const accept = await chooser.element().getAttribute('accept');
    assert(/application\/pdf/.test(accept) && /image\//.test(accept), accept);
    await chooser.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('D L N') });
    await page.getByRole('alert').waitFor({ timeout: 5000 });
    assert(/isn’t a photo, screenshot or PDF/.test(await page.getByRole('alert').innerText()), await page.getByRole('alert').innerText());
  });

  if (scheme === 'dark') {
    await check(`[${scheme}] a photo is refused with an explanation when no on-device OCR engine is available`, async () => {
      const png = encodePng({ width: 2, height: 2, data: new Uint8Array(16).fill(255) });
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Choose file' }).click()]);
      await chooser.setFiles({ name: 'rota.png', mimeType: 'image/png', buffer: png });
      await page.getByRole('alert').filter({ hasText: 'can’t read rota photos yet' }).waitFor({ timeout: 10_000 });
      assert(await page.getByRole('button', { name: 'Try the sample rota' }).isVisible(), 'sample still offered');
    });
  }

  await page.getByRole('button', { name: 'Try the sample rota' }).click();
  await page.waitForSelector('.rv-list', { timeout: 10_000 });
  await check(`[${scheme}] Review Shifts (Jamie, mockup sample): five rows, uncertain time at 67%`, async () => {
    assert(/We found 5 shifts in your rota\./.test(await page.locator('.rv-intro').innerText()), 'intro');
    assert((await page.locator('.rv-row').count()) === 5, 'five rows');
    assert((await page.locator('.rv-row.warn').count()) === 1 && (await page.locator('.rv-icon.ok').count()) === 4, 'one amber, four green');
    assert(/Fri 11 Dec may be incorrect \(67% confidence\)/.test(await page.locator('.rv-uncertain').innerText()), 'uncertain card');
    assert(await page.getByRole('button', { name: 'Import 5 Shifts' }).isEnabled(), 'import ready');
    assert(/already in your calendar/.test(await page.locator('.rv-summary').innerText()), 'duplicate explained');
  });
  await shot(page, `${p}-10-rota-review`);
  await check(`[${scheme}] Edit Time confirms the uncertain time; import and undo work`, async () => {
    await page.getByRole('button', { name: 'Edit Time' }).click();
    const start = page.getByLabel('Start for Fri 11 Dec');
    await start.fill('08:00');
    await start.press('Enter');
    assert((await page.locator('.rv-uncertain').count()) === 0, 'uncertainty resolved');
    await page.getByRole('button', { name: 'Import 5 Shifts' }).click();
    await page.getByText(/Rota imported into Jamie Work/).waitFor({ timeout: 5000 });
    assert(/\+3 added/.test(await page.locator('.review-head').innerText()), 'counts');
    await page.getByRole('button', { name: 'Undo import' }).click();
    await page.locator('.toast').filter({ hasText: 'Import undone. Your calendar is back as it was.' }).waitFor({ timeout: 5000 });
  });

  await viewAs(page, 'Sam');
  await nav(page, 'Rota Import');
  await page.getByRole('button', { name: 'Try the sample rota' }).click();
  await page.waitForSelector('.rv-list', { timeout: 10_000 });
  await check(`[${scheme}] review (as Sam): change, missing shift and blockers stop the import`, async () => {
    assert((await page.locator('.rv-row').count()) === 14, 'fourteen rows');
    assert((await page.locator('.rv-status', { hasText: 'Changed' }).count()) === 1, 'one change');
    assert((await page.locator('.rv-status', { hasText: 'Not on new rota' }).count()) === 1, 'one missing shift');
    assert(/Answer 3 questions/.test(await page.locator('.rv-summary').innerText()), 'three answers needed');
    assert(await page.getByRole('button', { name: /^Import/ }).isDisabled(), 'import blocked');
  });
  await page.locator('.rv-row.issue').first().scrollIntoViewIfNeeded();
  await shot(page, `${p}-11-rota-review-blocked`);
  // rota-004: all-day leave asks whether it replaces the shifts that day; No until the owner says Yes.
  const leaveChoice = page.getByRole('group', { name: /^Does the leave on .+ replace your shifts\?$/ });
  await check(`[${scheme}] review (as Sam): the leave day asks whether it replaces the shifts that day, No by default`, async () => {
    assert((await leaveChoice.count()) === 1, 'offered on the one all-day leave row');
    assert((await leaveChoice.getAttribute('aria-label')) === 'Does the leave on Thu 7 Jan replace your shifts?', await leaveChoice.getAttribute('aria-label'));
    assert((await leaveChoice.getByRole('button', { name: 'No' }).getAttribute('aria-pressed')) === 'true', 'No by default');
    assert((await leaveChoice.getByRole('button', { name: 'Yes' }).getAttribute('aria-pressed')) === 'false', 'Yes only when chosen');
    assert(!/will replace your shifts/.test(await page.locator('.rv-summary').innerText()), 'nothing said before the owner chooses');
  });
  await leaveChoice.scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  await shot(page, `${p}-24-rota-review-leave`);
  await check(`[${scheme}] Yes and No answer the leave question; one is pressed at a time`, async () => {
    const pressed = async () => [await leaveChoice.getByRole('button', { name: 'No' }).getAttribute('aria-pressed'), await leaveChoice.getByRole('button', { name: 'Yes' }).getAttribute('aria-pressed')].join('/');
    await leaveChoice.getByRole('button', { name: 'Yes' }).click();
    assert((await pressed()) === 'false/true', `after Yes: ${await pressed()}`);
    await leaveChoice.getByRole('button', { name: 'No' }).click();
    assert((await pressed()) === 'true/false', `after No: ${await pressed()}`);
    await leaveChoice.getByRole('button', { name: 'Yes' }).click();
  });
  await check(`[${scheme}] answering enables import; import and undo work`, async () => {
    const rows = page.locator('.rv-row');
    await rows.nth(5).getByRole('button', { name: 'Remove' }).click();
    const endInput = rows.nth(8).getByLabel(/^End for /);
    await endInput.fill('16:00');
    await endInput.press('Enter');
    await rows.nth(13).getByLabel(/^Shift code for /).selectOption('N');
    const btn = page.getByRole('button', { name: /^Import/ });
    assert(await btn.isEnabled(), 'import enabled once answered');
    const summary = await page.locator('.rv-summary').innerText();
    assert(/1 leave day will replace your shifts\./.test(summary), `the leave confirmed above is in the summary: ${summary}`);
    await btn.click();
    await page.getByText(/Rota imported into Sam Work/).waitFor({ timeout: 5000 });
    const undoLine = await page.locator('.done-body p.muted').innerText();
    assert(/you can undo it in one step until 10:30 on Thursday 31 December\./.test(undoLine), `undo window from undoAvailableUntil(): ${undoLine}`);
    await page.getByRole('button', { name: 'Undo import' }).click();
    await page.locator('.toast').filter({ hasText: 'Import undone. Your calendar is back as it was.' }).waitFor({ timeout: 5000 });
  });

  await viewAs(page, 'Jamie');
  await page.locator('.side-add').click();
  await check(`[${scheme}] calendars (sidebar "+"): ownership matrix and colour customisation`, async () => {
    const card = page.locator('.cal-card', { hasText: 'Sam Work' });
    assert(/You: View only/.test(await card.locator('.cal-card-head .badge').innerText()), 'Jamie is view-only on Sam Work');
    assert(await card.getByLabel('Name').isDisabled(), 'rename disabled for non-owner');
    const famCard = page.locator('.cal-card', { hasText: 'Shared household calendar' });
    await famCard.getByRole('button', { name: 'Use #E2A336' }).click();
    const vars = await page.evaluate(() => {
      const s = getComputedStyle(document.documentElement);
      return [s.getPropertyValue('--cal-family').trim(), s.getPropertyValue('--cal-family-fill').trim()];
    });
    assert(vars[0].toUpperCase() === '#E2A336', vars[0]);
    assert(/^#[0-9A-F]{6}$/i.test(vars[1]) && vars[1].toUpperCase() !== '#E2A336', `AA fill derived: ${vars[1]}`);
    await famCard.getByRole('button', { name: 'Default' }).click();
  });
  await shot(page, `${p}-12-calendars`);

  await nav(page, 'Settings');
  await check(`[${scheme}] settings: Day / Night / System themes, explicit override`, async () => {
    const labels = await page.getByRole('group', { name: 'Theme' }).getByRole('button').allInnerTexts();
    assert(labels.map((l) => l.trim()).join('|') === 'System|Day|Night', labels.join('|'));
    const other = scheme === 'dark' ? 'Day' : 'Night';
    await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: other }).click();
    const applied = await page.evaluate(() => document.documentElement.dataset.theme);
    await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'System' }).click();
    assert(applied === (other === 'Day' ? 'light' : 'dark'), applied);
  });
  // WebKit (Browsers run 46879638219): right after a theme switch the text colour of the .app subtree
  // was the previous theme's for about a second. Cause: the reduced-motion rule gave every element a
  // 0.01 ms transition of every property (this run uses reduced motion, as that one did). This checks,
  // at once and without waiting, the wordmark's computed colour and its painted pixels.
  await check(`[${scheme}] right after a theme switch the wordmark is computed and painted in the theme's text colour`, async () => {
    try {
      await themeColourCheck();
    } finally {
      await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'System' }).click();
    }
  });
  async function themeColourCheck() {
    // In WebKit the painted pixels come from a second page of the same bundle (see PAINT_CSP).
    const second = paintOnSecondPage ? await newPage({ width: 1440, height: 900, scheme, at: '/__e2e-paint/' }) : null;
    if (second) await nav(second.page, 'Settings');
    try {
      await themeColours(second);
      if (second) assert(second.errors.length === 0, `the paint page logged: ${second.errors.join(' | ')}`);
    } finally {
      await second?.context.close();
    }
  }
  async function themeColours(second) {
    for (const choice of [scheme === 'dark' ? 'Day' : 'Night', 'System']) {
      await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: choice }).click();
      if (second) await second.page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: choice }).click();
      const now = await page.evaluate(() => {
        const hex = (c) => '#' + c.match(/\d+/g).slice(0, 3).map((n) => Number(n).toString(16).padStart(2, '0')).join('');
        const probe = document.createElement('span');
        probe.style.color = getComputedStyle(document.documentElement).getPropertyValue('--text').trim();
        document.body.append(probe);
        const expected = hex(getComputedStyle(probe).color);
        probe.remove();
        return { expected, brandName: hex(getComputedStyle(document.querySelector('.brand-name')).color), inherited: hex(getComputedStyle(document.querySelector('.brand')).color) };
      });
      assert(now.inherited === now.expected, `after "${choice}": .brand (inherited) computed ${now.inherited}, the theme's --text is ${now.expected}`);
      assert(now.brandName === now.expected, `after "${choice}": .brand-name computed ${now.brandName}, the theme's --text is ${now.expected}`);
      const png = decodePng(await (second?.page ?? page).locator('.brand-name').screenshot({ animations: 'disabled' }));
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(now.expected.slice(i, i + 2), 16));
      let close = 0;
      for (let i = 0; i < png.data.length; i += 4) if (Math.abs(png.data[i] - r) + Math.abs(png.data[i + 1] - g) + Math.abs(png.data[i + 2] - b) <= 48) close++;
      assert(close >= 40, `after "${choice}": only ${close} wordmark pixels are painted near ${now.expected}`);
    }
  }
  await shot(page, `${p}-14-settings`);

  if (scheme === 'dark') {
    await check(`[${scheme}] sync status: offline edits wait as pending, then sync on reconnect`, async () => {
      const status = page.locator('.sidebar .sync-status');
      assert((await status.getAttribute('class')).includes('idle') && (await status.locator('.badge').count()) === 0, 'nothing drawn while synced');
      await page.getByRole('switch', { name: 'Simulate offline' }).click();
      await status.getByText('Offline').waitFor({ timeout: 5000 });
      await page.locator('.sidebar .nav-item', { hasText: /^Calendar$/ }).click();
      await page.getByRole('button', { name: 'New Event' }).click();
      await page.waitForSelector('dialog.sheet[open]');
      await page.getByLabel('Title').fill('Offline plan');
      await page.getByRole('button', { name: 'Add event' }).click();
      await page.waitForSelector('dialog.sheet:not([open])', { state: 'attached' });
      await status.getByText('1 change waiting to sync').waitFor({ timeout: 5000 });
    });
    await shot(page, `${p}-15-sync-offline`);
    await check(`[${scheme}] rota import while offline is refused with an accessible message`, async () => {
      // Each demo user is a separate device: take Sam's offline too, then try an import.
      await viewAs(page, 'Sam');
      await page.getByRole('switch', { name: 'Simulate offline' }).click();
      await nav(page, 'Rota Import');
      await page.getByRole('button', { name: 'Try the sample rota' }).click();
      await page.waitForSelector('.rv-list', { timeout: 10_000 });
      const rows = page.locator('.rv-row');
      for (const i of [5, 8, 13]) await rows.nth(i).getByLabel(/^Include /).uncheck();
      await page.getByRole('button', { name: /^Import/ }).click();
      const alert = page.locator('.rv-summary [role="alert"]');
      await alert.waitFor({ timeout: 5000 });
      assert(/offline/i.test(await alert.innerText()), await alert.innerText());
      await nav(page, 'Settings');
      await page.getByRole('switch', { name: 'Simulate offline' }).click();
      await page.getByRole('group', { name: 'Viewing as' }).getByRole('button', { name: 'Jamie' }).click();
    });
    await check(`[${scheme}] reconnecting replays the queued change`, async () => {
      await nav(page, 'Settings');
      await page.getByRole('switch', { name: 'Simulate offline' }).click();
      const status = page.locator('.sidebar .sync-status');
      await page.waitForFunction(() => document.querySelector('.sidebar .sync-status')?.classList.contains('idle'), null, { timeout: 5000 });
      assert((await status.locator('.badge').count()) === 0, 'synced again');
    });
    await check(`[${scheme}] simulated conflict shows both versions and needs an explicit choice`, async () => {
      await page.getByRole('button', { name: 'Simulate conflict' }).click();
      await page.waitForSelector('dialog.sheet[open] .conflict-table');
      const heads = await page.locator('.conflict-table thead th').allInnerTexts();
      assert(heads[1] === 'Sam’s version' && heads[2] === 'Your version', heads.join('|'));
      const notes = page.locator('.conflict-table tbody tr', { hasText: 'Notes' });
      assert(/You changed/.test(await notes.locator('th').innerText()), 'my change marked');
      const when = page.locator('.conflict-table tbody tr', { hasText: 'When' });
      assert(/Sam changed/.test(await when.locator('th').innerText()), 'their change marked');
      assert(/1 conflict/.test(await page.locator('.sidebar .sync-status').innerText()), 'status shows the conflict');
    });
    await shot(page, `${p}-16-conflict`);
    await check(`[${scheme}] keeping their version resolves the conflict`, async () => {
      await page.getByRole('button', { name: 'Keep Sam’s' }).click();
      await page.waitForSelector('dialog.sheet:not([open])', { state: 'attached' });
      await page.getByRole('status').filter({ hasText: 'Kept Sam’s version.' }).waitFor({ timeout: 5000 });
      await page.waitForFunction(() => document.querySelector('.sidebar .sync-status')?.classList.contains('idle'), null, { timeout: 5000 });
    });
  }

  await check(`[${scheme}] design tokens are a static stylesheet: no <style> elements under a strict CSP`, async () => {
    const r = await page.evaluate(() => ({ styles: document.querySelectorAll('style').length, canvas: getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim() }));
    assert(r.styles === 0, `${r.styles} <style> elements`);
    assert(r.canvas === (scheme === 'dark' ? '#101622' : '#F3F5F9'), r.canvas);
  });
  await check(`[${scheme}] no horizontal overflow`, async () => assert(await noOverflow(page), 'overflow'));
  await check(`[${scheme}] no console or page errors (including CSP violations)`, async () => {
    assert(errors.length === 0, errors.join(' | '));
  });
  await context.close();
}

// ---------------------------------------------------------------- Mobile
for (const scheme of ['dark', 'light']) {
  console.log(`\nMobile 390x844 (${scheme})`);
  const { page, context, errors } = await newPage({ width: 390, height: 844, scheme, mobile: true });
  const p = `mobile-${scheme}`;

  await check(`[${scheme}] first launch shows the welcome screen`, async () => {
    assert((await page.locator('.welcome-title').innerText()) === 'SYNC LIFE', 'title');
    const rows = await page.locator('.welcome-list li').allInnerTexts();
    assert(rows.map((r) => r.trim()).join('|') === 'Work (your own)|Family (shared)|Together Time', rows.join('|'));
  });
  await shot(page, `${p}-01-welcome`);
  await check(`[${scheme}] "Sign in or Create Account" opens sign-in: Demo or Household server`, async () => {
    await page.getByRole('button', { name: 'Sign in or Create Account' }).click();
    await page.getByRole('heading', { name: 'Sign in or create an account' }).waitFor({ timeout: 5000 });
    const choice = page.getByRole('group', { name: 'Connect to' });
    assert((await choice.getByRole('button', { name: 'Demo (on this device)', pressed: true }).count()) === 1, 'demo selected');
    await choice.getByRole('button', { name: 'Household server' }).click();
    assert(await page.getByLabel('Server address').isVisible(), 'server address field');
    await choice.getByRole('button', { name: 'Demo (on this device)' }).click();
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor({ timeout: 5000 });
    assert(await page.getByRole('button', { name: 'Continue as Jamie' }).isVisible(), 'demo accounts offered');
    assert(await noOverflow(page), 'no horizontal overflow');
  });
  await shot(page, `${p}-12-sign-in`);
  await page.getByRole('button', { name: 'Continue as Jamie' }).click();

  await check(`[${scheme}] month: top bar, Month | Agenda | Availability, dots and calendar list; no bottom tab bar`, async () => {
    await page.locator('.m-topbar-title').waitFor({ timeout: 5000 });
    assert((await page.locator('.bottom-nav').count()) === 0, 'no bottom tab bar');
    assert((await page.locator('.m-topbar-title').innerText()) === 'December 2026', 'title');
    const tabs = await page.getByRole('group', { name: 'Calendar view' }).getByRole('button').allInnerTexts();
    assert(tabs.join('|') === 'Month|Agenda|Availability', tabs.join('|'));
    assert((await page.locator('button.m-day').count()) === 31, 'December days only');
    assert((await page.locator('.m-day.selected').innerText()).startsWith('1'), 'selected date');
    assert((await page.locator('.m-day .m-dots span').count()) >= 15, 'calendar dots');
    const cals = await page.locator('.m-cal-name').allInnerTexts();
    assert(cals.join('|') === 'Jamie Work (mine)|Sam Work (Sam’s)|Family (shared)', cals.join('|'));
    assert(await noOverflow(page), 'no horizontal overflow');
  });
  await shot(page, `${p}-02-month`);

  await page.locator('.m-dayhead .event-row').first().click();
  await page.waitForSelector('dialog.sheet[open]');
  await shot(page, `${p}-09-event`);
  await page.getByRole('button', { name: 'Close' }).last().click();

  await setView(page, 'Agenda');
  await check(`[${scheme}] agenda: filled cards under day headings, as in the mockup`, async () => {
    const heads = await page.locator('.agenda-heading').allInnerTexts();
    assert(/^Today\s*•\s*Tue 1 Dec$/.test(heads[0]) && heads.slice(1, 4).join('|') === 'Thu 3 Dec|Fri 4 Dec|Sun 6 Dec', heads.slice(0, 4).join('|'));
    const titles = await page.locator('.event-row .title').allInnerTexts();
    assert(titles.slice(0, 4).join('|') === 'Jamie – Day Shift|Sam – Late Shift|Jamie – Day Shift|Family – Cinema', titles.slice(0, 4).join('|'));
    assert(await noOverflow(page), 'no horizontal overflow');
  });
  await shot(page, `${p}-03-agenda`);

  await setView(page, 'Availability');
  await check(`[${scheme}] availability tab: strips, legend and Find Next Slot`, async () => {
    assert((await page.locator('ul.strip').count()) === 2 && (await page.locator('ul.strip .seg').count()) === 14, 'strips');
    assert(await page.getByRole('button', { name: 'Find Next Slot' }).isVisible(), 'button');
    assert(await noOverflow(page), 'no horizontal overflow');
  });
  await shot(page, `${p}-07-availability`);
  await setView(page, 'Month');

  await check(`[${scheme}] calendar icon opens navigation`, async () => {
    await page.getByRole('button', { name: 'Menu' }).click();
    const items = await page.getByRole('dialog', { name: 'Menu' }).locator('.m-menu-item').allInnerTexts();
    assert(items.join('|') === 'Calendar|Together Time|Rota Import|Calendars|Settings', items.join('|'));
  });
  await shot(page, `${p}-08-menu`);
  await page.keyboard.press('Escape');

  await mnav(page, 'Together Time');
  await check(`[${scheme}] Together Time screen (mockup 6)`, async () => {
    assert((await page.locator('.m-topbar-title').innerText()) === 'Together Time', 'title');
    assert(/This Week\s*Mon 30 Nov – Sun 6 Dec/.test(await page.locator('.week-select').innerText()), 'week selector');
    assert(/Suggested Together Time/.test(await page.locator('.suggested').innerText()), 'suggestion');
    assert(await noOverflow(page), 'no horizontal overflow');
  });
  await shot(page, `${p}-06-together-time`);
  await page.getByRole('button', { name: 'Back to calendar' }).click();

  await mnav(page, 'Rota Import');
  await check(`[${scheme}] Import Rota: viewfinder, shutter = camera capture, gallery = file picker, flash disabled`, async () => {
    assert((await page.locator('.m-topbar-title').innerText()) === 'Import Rota', 'title');
    assert(await page.getByRole('button', { name: 'Take photo' }).isVisible(), 'shutter');
    assert(await page.getByRole('button', { name: 'Choose from library' }).isVisible(), 'gallery');
    assert(await page.getByRole('button', { name: /^Flash/ }).isDisabled(), 'flash decorative');
    // The web PlatformServices offers capturePhoto only where the browser implements the
    // input "capture" attribute (phones); headless desktop Chromium does not, so the shutter
    // falls back to an image-only picker there.
    const camera = await page.evaluate(() => 'capture' in document.createElement('input'));
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Take photo' }).click()]);
    const input = chooser.element();
    if (camera) assert((await input.getAttribute('capture')) === 'environment', 'shutter opens the camera (PlatformServices.capturePhoto)');
    else assert(/^image\//.test((await input.getAttribute('accept')) ?? '') && !(await input.getAttribute('accept')).includes('pdf'), 'image-only picker without camera support');
    await chooser.setFiles([]);
    assert(await noOverflow(page), 'no horizontal overflow');
  });
  await shot(page, `${p}-04-import-rota`);
  await page.getByRole('button', { name: 'Try the sample rota' }).click();
  await page.waitForSelector('.rv-list', { timeout: 10_000 });
  await check(`[${scheme}] Review Shifts (mockup 5): checkbox rows, uncertain card, Edit Time + Import 5 Shifts`, async () => {
    assert((await page.locator('.m-topbar-title').innerText()) === 'Review Shifts', 'title');
    assert((await page.locator('.rv-row').count()) === 5, 'five rows');
    assert(await page.getByRole('button', { name: 'Edit Time' }).isVisible(), 'Edit Time');
    assert(await page.getByRole('button', { name: 'Import 5 Shifts' }).isEnabled(), 'Import');
    assert(await noOverflow(page), 'no horizontal overflow');
  });
  await shot(page, `${p}-05-review-shifts`);
  await page.getByRole('button', { name: 'Back to Import Rota' }).click();
  await page.getByRole('button', { name: 'Back to calendar' }).click();

  await mnav(page, 'Calendars');
  await shot(page, `${p}-10-calendars`);
  await page.getByRole('button', { name: 'Back to calendar' }).click();
  await mnav(page, 'Settings');
  await check(`[${scheme}] mobile settings keep the prototype controls`, async () => {
    assert(await page.getByRole('group', { name: 'Viewing as' }).isVisible(), 'Viewing as');
    assert(await noOverflow(page), 'no horizontal overflow');
  });
  await shot(page, `${p}-11-settings`);

  await check(`[${scheme}] mobile: no console or page errors (including CSP violations)`, async () => {
    assert(errors.length === 0, errors.join(' | '));
  });
  await context.close();
}

// ---------------------------------------------------------------- Tablet sanity
{
  console.log('\nTablet 1024x768 (light)');
  const { page, context, errors } = await newPage({ width: 1024, height: 768, scheme: 'light', frame: false });
  await check('[tablet] desktop layout without right rail, no overflow', async () => {
    assert(await page.locator('.sidebar').isVisible(), 'sidebar');
    assert((await page.locator('.rail').count()) === 0, 'rail hidden');
    assert(await noOverflow(page), 'no horizontal overflow');
  });
  await shot(page, 'tablet-light-01-month');
  await check('[tablet] no console or page errors', async () => assert(errors.length === 0, errors.join(' | ')));
  await context.close();
}

// ---------------------------------------------------------------- Accounts and pairing (demo connection, real sync stack)
for (const scheme of ['dark', 'light']) {
  console.log(`\nAccounts (${scheme})`);
  const { page, context, errors, expected } = await newPage({ width: 1440, height: 900, scheme });
  const tag = `[accounts ${scheme}]`;
  const field = (label) => page.getByLabel(label, { exact: true });
  await nav(page, 'Settings');
  await check(`${tag} Settings shows the account, connection and sign-out`, async () => {
    const group = page.getByRole('region', { name: 'Account and household' });
    assert(/Jamie/.test(await group.innerText()) && /Household with Sam/.test(await group.innerText()), await group.innerText());
    assert(/Demo \(on this device\)/.test(await group.innerText()), 'connection shown');
  });
  await check(`${tag} sign out returns to sign-in and removes the household from the screen`, async () => {
    await page.getByRole('region', { name: 'Account and household' }).getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('heading', { name: 'Sign in or create an account' }).waitFor({ timeout: 5000 });
    assert((await page.locator('.sidebar').count()) === 0, 'calendar hidden');
    assert(await page.locator('.titlebar').isVisible(), 'window chrome kept');
  });
  if (scheme === 'dark') {
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor();
    await check(`${tag} wrong password is refused accessibly`, async () => {
      await field('Email').fill('jamie@demo.synclife.invalid');
      await field('Password').fill('wrong password!');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      const alert = page.getByRole('alert');
      await alert.waitFor({ timeout: 5000 });
      assert(/email or password isn’t right/.test(await alert.innerText()), await alert.innerText());
    });
    await page.getByRole('button', { name: 'Create an account' }).click();
    await check(`${tag} create account validates, then asks to set up a household`, async () => {
      await page.getByRole('button', { name: 'Create Account' }).click();
      assert(await page.getByText('Enter your name.').isVisible(), 'name required');
      await field('Your name').fill('Alex Rivers');
      await field('Email').fill('alex@example.invalid');
      await field('Password').fill('short');
      await page.getByRole('button', { name: 'Create Account' }).click();
      assert(await page.getByText('Use at least 12 characters.').first().isVisible(), 'password policy');
      await field('Password').fill('correct horse battery');
      await page.getByRole('button', { name: 'Create Account' }).click();
      await page.getByRole('heading', { name: 'Set up your household' }).waitFor({ timeout: 5000 });
    });
    await shot(page, 'desktop-dark-18-household');
    let code = '';
    await check(`${tag} create household, then an invite code for the partner`, async () => {
      await page.getByRole('form', { name: 'Create a household' }).getByRole('button', { name: 'Create Household' }).click();
      await page.getByRole('heading', { name: 'Invite your partner' }).waitFor({ timeout: 5000 });
      await page.getByRole('button', { name: 'Create Invite Code' }).click();
      await page.locator('.acct-code').waitFor({ timeout: 5000 });
      code = (await page.locator('.acct-code').innerText()).trim();
      assert(code.length >= 16, `code ${code}`);
      await page.getByRole('button', { name: 'Check if my partner has joined' }).click();
      assert(await page.getByRole('heading', { name: 'Invite your partner' }).isVisible(), 'still waiting');
      await page.getByRole('button', { name: 'Sign out' }).click();
      await page.getByRole('heading', { name: 'Sign in or create an account' }).waitFor({ timeout: 5000 });
    });
    await check(`${tag} the partner creates an account and joins with the code; both see the new household`, async () => {
      await page.getByRole('button', { name: 'Create Account' }).click();
      await field('Your name').fill('Robin');
      await field('Email').fill('robin@example.invalid');
      await field('Password').fill('another long password');
      await page.getByRole('button', { name: 'Create Account' }).click();
      await page.getByRole('heading', { name: 'Set up your household' }).waitFor({ timeout: 5000 });
      const join = page.getByRole('form', { name: 'Join your partner' });
      await join.getByLabel('Invite code').fill('not-a-real-code');
      await join.getByRole('button', { name: 'Join Household' }).click();
      await join.getByRole('alert').waitFor({ timeout: 5000 });
      assert(/isn’t valid/.test(await join.getByRole('alert').innerText()), 'bad code explained');
      await join.getByLabel('Invite code').fill(code);
      await join.getByRole('button', { name: 'Join Household' }).click();
      await page.locator('.sidebar').waitFor({ timeout: 5000 });
      await page.waitForSelector('.app[aria-busy="false"]');
      const names = await page.locator('.cal-toggle-name').allInnerTexts();
      assert(names.join('|') === 'Alex Work|Robin Work|Family', names.join('|'));
      assert((await page.locator('.month-grid .pill').count()) === 0, 'a new household starts empty');
    });
    await check(`${tag} signing back in as the household creator shows the paired household`, async () => {
      await nav(page, 'Settings');
      await page.getByRole('region', { name: 'Account and household' }).getByRole('button', { name: 'Sign out' }).click();
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await field('Email').fill('alex@example.invalid');
      await field('Password').fill('correct horse battery');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await page.locator('.sidebar').waitFor({ timeout: 5000 });
      await nav(page, 'Settings');
      assert(/Household with Robin/.test(await page.getByRole('region', { name: 'Account and household' }).innerText()), 'paired');
      assert((await page.getByRole('region', { name: 'Prototype' }).getByRole('group', { name: 'Viewing as' }).count()) === 0, 'demo-only controls hidden outside the demo household');
      await page.getByRole('region', { name: 'Account and household' }).getByRole('button', { name: 'Sign out' }).click();
    });
  }
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor();
  await page.mouse.move(0, 0);
  await shot(page, `desktop-${scheme}-17-sign-in`);
  await check(`${tag} the demo household is one click away again`, async () => {
    await page.getByRole('button', { name: 'Continue as Sam' }).click();
    await page.locator('.sidebar').waitFor({ timeout: 5000 });
    await page.waitForSelector('.app[aria-busy="false"]');
    const meta = await page.locator('.cal-toggle-meta').allTextContents();
    assert(/You: Owner/.test(meta[1]) && /You: View only/.test(meta[0]), meta.join(' / '));
  });
  const account = () => page.getByRole('region', { name: 'Account and household' });
  const status = page.locator('.sidebar .sync-status');
  /** Settings > Change > Household server > address > Sign in: the server's own sign-in form. */
  const openServerSignIn = async (address) => {
    await nav(page, 'Settings');
    await account().getByRole('button', { name: 'Change' }).click();
    await page.getByRole('group', { name: 'Connect to' }).getByRole('button', { name: 'Household server' }).click();
    await field('Server address').fill(address);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor({ timeout: 5000 });
  };
  const submitServerSignIn = async () => {
    await field('Email').fill('sam@example.invalid');
    await field('Password').fill('long enough password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    const alert = page.getByRole('alert');
    await alert.waitFor({ timeout: 10_000 });
    return (await alert.innerText()).trim();
  };
  /** Back from the server's sign-in, then Back from "Connect to": the household this device is still in. */
  const backToHousehold = async () => {
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByRole('heading', { name: 'Sign in or create an account' }).waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: 'Back' }).click();
    await account().waitFor({ timeout: 5000 });
  };
  const stillInSamsHousehold = async () => {
    const text = await account().innerText();
    assert(/Sam/.test(text) && /Household with Jamie/.test(text) && /Demo \(on this device\)/.test(text), text);
    await status.getByText('1 change waiting to sync').waitFor({ timeout: 5000 });
  };

  await check(`${tag} an offline change waits in the queue before switching is tried`, async () => {
    await nav(page, 'Settings');
    await page.getByRole('switch', { name: 'Simulate offline' }).click();
    await status.getByText('Offline').waitFor({ timeout: 5000 });
    await nav(page, 'Calendar');
    await page.getByRole('button', { name: 'New Event' }).click();
    await page.waitForSelector('dialog.sheet[open]');
    await page.getByLabel('Title').fill('Kept while switching');
    await page.getByRole('button', { name: 'Add event' }).click();
    await page.waitForSelector('dialog.sheet:not([open])', { state: 'attached' });
    await status.getByText('1 change waiting to sync').waitFor({ timeout: 5000 });
  });
  await check(`${tag} household server: the address is checked, then the server's own sign-in opens`, async () => {
    await nav(page, 'Settings');
    await account().getByRole('button', { name: 'Change' }).click();
    await page.getByRole('group', { name: 'Connect to' }).getByRole('button', { name: 'Household server' }).click();
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    assert(await page.getByText('Enter your household server’s address.').isVisible(), 'address required');
    await field('Server address').fill('http://example.com');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('alert').waitFor({ timeout: 5000 });
    assert(/https/.test(await page.getByRole('alert').innerText()), await page.getByRole('alert').innerText());
    // The real @synclife/sync connection is created lazily: nothing is fetched until credentials are sent
    // (this page's CSP only allows its own origin; a household server's origin is added at build time).
    await field('Server address').fill('https://calendar.example.invalid');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByText('Household server: calendar.example.invalid').waitFor({ timeout: 5000 });
    assert(await page.getByLabel('Email').isVisible() && await page.getByLabel('Password', { exact: true }).isVisible(), 'server sign-in form');
  });
  await check(`${tag} ISS-032: a server blocked by the page's connect-src is "can't reach", not "offline"`, async () => {
    expected.push(/calendar\.example\.invalid/);
    const text = await submitServerSignIn();
    assert(text === 'Can’t reach calendar.example.invalid. Check the address or try again later.', text);
  });
  await check(`${tag} ISS-030: Back returns to "Connect to" with the server kept, then to the household, which never changed`, async () => {
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByRole('heading', { name: 'Sign in or create an account' }).waitFor({ timeout: 5000 });
    assert((await page.getByRole('group', { name: 'Connect to' }).getByRole('button', { name: 'Household server', pressed: true }).count()) === 1, 'server still chosen');
    assert((await field('Server address').inputValue()) === 'https://calendar.example.invalid', 'address kept');
    await page.getByRole('button', { name: 'Back' }).click();
    await account().waitFor({ timeout: 5000 });
    await stillInSamsHousehold();
    await nav(page, 'Calendar');
    await page.locator('.month-grid .pill', { hasText: 'Kept while switching' }).first().waitFor({ timeout: 5000 });
  });
  await check(`${tag} ISS-032: a server that answers with an error is named, and nothing changes`, async () => {
    expected.push(/__e2e\/http-500|status of 500/);
    await openServerSignIn(`${base}/__e2e/http-500`);
    const host = new URL(base).host;
    const text = await submitServerSignIn();
    assert(text === `${host} had a problem and couldn’t finish. Try again later.`, text);
    await backToHousehold();
    await stillInSamsHousehold();
  });
  await check(`${tag} ISS-032: an address that isn't a SYNC LIFE server is explained`, async () => {
    expected.push(/no-server-here|status of 404/);
    await openServerSignIn(`${base}/no-server-here`);
    const text = await submitServerSignIn();
    assert(text === `${new URL(base).host} answered, but it doesn’t look like a SYNC LIFE server. Check the address.`, text);
    await backToHousehold();
    await stillInSamsHousehold();
  });
  await check(`${tag} ISS-032: with the device offline the sign-in says so, and sends nothing`, async () => {
    await context.setOffline(true);
    try {
      await openServerSignIn('https://offline.example.invalid');
      const text = await submitServerSignIn();
      assert(text === 'You’re offline. Connect and try again.', text);
    } finally {
      await context.setOffline(false);
    }
    await backToHousehold();
    await stillInSamsHousehold();
  });
  await check(`${tag} after all that, the queued change replays to the household it was made in`, async () => {
    await page.getByRole('switch', { name: 'Simulate offline' }).click();
    await page.waitForFunction(() => document.querySelector('.sidebar .sync-status')?.classList.contains('idle'), null, { timeout: 5000 });
  });
  await check(`${tag} no console or page errors`, async () => assert(errors.length === 0, errors.join(' | ')));
  await context.close();
}

// ---------------------------------------------------------------- Undo an import while offline (ISS-031)
{
  console.log('\nUndo an import while offline (ISS-031)');
  const { page, context, errors } = await newPage({ width: 1440, height: 900, scheme: 'dark' });
  const status = page.locator('.sidebar .sync-status');
  const toast = (text) => page.locator('.toast').filter({ hasText: text });
  const offline = async () => {
    await nav(page, 'Settings');
    await page.getByRole('switch', { name: 'Simulate offline' }).click();
  };
  await check('[undo] an import undone while offline waits as pending, then finishes on reconnect, truthfully', async () => {
    await nav(page, 'Rota Import');
    await page.getByRole('button', { name: 'Try the sample rota' }).click();
    await page.waitForSelector('.rv-list', { timeout: 10_000 });
    await page.getByRole('button', { name: 'Import 5 Shifts' }).click();
    await page.getByText(/Rota imported into Jamie Work/).waitFor({ timeout: 5000 });
    await offline();
    await status.getByText('Offline').waitFor({ timeout: 5000 });
    await nav(page, 'Rota Import');
    const recent = page.locator('.recent-import').first();
    await recent.getByRole('button', { name: 'Undo' }).click();
    await toast('Undo is waiting: you’re offline.').waitFor({ timeout: 5000 });
    await recent.getByText('undo waiting to sync').waitFor({ timeout: 5000 });
    assert((await recent.getByRole('button', { name: 'Undo' }).count()) === 0, 'no second undo while one waits');
    await status.getByText('1 change waiting to sync').waitFor({ timeout: 5000 });
    await offline();
    await toast('Import undone. Your calendar is back as it was.').waitFor({ timeout: 10_000 });
    await page.waitForFunction(() => document.querySelector('.sidebar .sync-status')?.classList.contains('idle'), null, { timeout: 5000 });
    await nav(page, 'Rota Import');
    await page.locator('.recent-import').first().getByText('undone').waitFor({ timeout: 5000 });
  });
  await check('[undo] no console or page errors', async () => assert(errors.length === 0, errors.join(' | ')));
  await context.close();
}

// ---------------------------------------------------------------- Rota Import with an on-device OCR engine (ISS-028)
{
  console.log('\nRota Import with an on-device OCR engine (test build with a fake engine)');
  await check('[ocr] the shipped bundle contains no test hook or fake engine', async () => {
    const shipped = await readFile(path.join(dist, 'app.js'), 'utf8');
    for (const marker of ['__synclifeE2E', 'e2e-fake-ocr']) assert(!shipped.includes(marker), `dist/app.js contains ${marker}`);
    const testBuild = await readFile(path.join(ocrDist, 'app.js'), 'utf8');
    assert(testBuild.includes('e2e-fake-ocr'), 'the test build has the fake engine');
  });
}
const rotaPng = (width = 64, height = 48) => {
  const data = new Uint8Array(width * height * 4).fill(235);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  for (let y = 10; y < 14; y++) for (let x = 8; x < width - 8; x++) data.fill(20, (y * width + x) * 4, (y * width + x) * 4 + 3);
  return encodePng({ width, height, data });
};
for (const scheme of ['dark', 'light']) {
  const { page, context, errors } = await newPage({ width: 1440, height: 900, scheme, at: '/__e2e-ocr/' });
  const tag = `[ocr ${scheme}]`;
  const ocr = (fn, arg) => page.evaluate(fn, arg);
  const setMode = (mode) => ocr((m) => (window.__synclifeE2E.ocr.mode = m), mode);
  const liveUrls = () => ocr(() => window.__synclifeE2E.ocr.liveUrls());
  const choose = async (name, buffer, mimeType = 'image/png') => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Choose file' }).click()]);
    await chooser.setFiles({ name, mimeType, buffer });
  };
  const reading = (name) => page.getByRole('heading', { name: `Reading “${name}”` });
  const alertText = async () => {
    const alert = page.locator('.rota-error[role="alert"]');
    await alert.waitFor({ timeout: 10_000 });
    return (await alert.innerText()).trim();
  };
  await nav(page, 'Rota Import');

  await check(`${tag} with an engine, Rota Import says photos are read on this device`, async () => {
    const details = page.locator('.details-body');
    assert(/Processing\s*On this device(?! \(sample)/.test(await details.innerText()), await details.innerText());
    assert(/On-device reading:/.test(await details.locator('.notice').innerText()), 'on-device notice');
  });
  await check(`${tag} reading shows real progress, that it stays on this device, and Cancel`, async () => {
    await setMode('hold');
    await choose('rota.png', rotaPng());
    await reading('rota.png').waitFor({ timeout: 5000 });
    await page.locator('.proc-status', { hasText: 'Reading the text on this device. Nothing is uploaded.' }).waitFor({ timeout: 10_000 });
    assert(await page.locator('.card-head .badge', { hasText: 'Stays on this device' }).isVisible(), 'on-device badge');
    assert((await page.locator('.steps li.active').innerText()).trim() === 'Read the text on the rota', 'first step active while reading');
    assert((await page.locator('.steps li.done').count()) === 0, 'nothing marked done before the text is read');
    assert(await page.getByRole('button', { name: 'Cancel' }).isVisible(), 'Cancel offered');
  });
  await shot(page, `desktop-${scheme}-19-rota-reading`);
  if (scheme === 'light') {
    await ocr(() => window.__synclifeE2E.ocr.release());
    await page.waitForSelector('.rv-list', { timeout: 10_000 });
    await page.getByRole('button', { name: 'Discard' }).click();
    await check(`${tag} no console or page errors`, async () => assert(errors.length === 0, errors.join(' | ')));
    await context.close();
    continue;
  }
  await check(`${tag} when the text is read, the review opens with the photo as evidence; Discard releases it`, async () => {
    await ocr(() => window.__synclifeE2E.ocr.release());
    await page.waitForSelector('.rv-list', { timeout: 10_000 });
    assert((await page.locator('.rv-row').count()) === 5, 'five rows read');
    assert((await ocr(() => window.__synclifeE2E.ocr.preprocessed)) === true, 'the photo was decoded and preprocessed in the browser before recognition');
    const workers = await ocr(() => window.__synclifeE2E.ocr.workers);
    assert(workers.some((u) => u.endsWith('/__e2e-ocr/ocr/rota-ocr-worker.js')), `prepared in the OCR worker (ISS-050): ${workers.join(', ')}`);
    assert((await ocr(() => window.__synclifeE2E.ocr.prepares)) >= 1, 'the photo went to the worker');
    assert(await page.locator('.source-preview img').isVisible(), 'the photo is shown beside the review, on this device');
    assert((await liveUrls()) === 1, 'one object URL while reviewing');
    await page.getByRole('button', { name: 'Discard' }).click();
    await page.getByRole('button', { name: 'Choose file' }).waitFor();
    assert((await liveUrls()) === 0, 'photo released after review');
  });
  await check(`${tag} Cancel stops the engine, releases the photo and saves nothing`, async () => {
    await setMode('hang');
    await choose('rota.png', rotaPng());
    await page.locator('.proc-status', { hasText: 'Reading the text' }).waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('status').filter({ hasText: 'Reading stopped. Nothing was saved.' }).waitFor({ timeout: 5000 });
    assert((await ocr(() => window.__synclifeE2E.ocr.aborted)) === 1, 'the engine received the abort');
    assert((await liveUrls()) === 0, 'photo released');
  });
  await check(`${tag} Cancel while the photo is being prepared stops the worker at once (ISS-050)`, async () => {
    await setMode('sample');
    const before = await ocr(() => ({ calls: window.__synclifeE2E.ocr.calls, prepares: window.__synclifeE2E.ocr.prepares, terminated: window.__synclifeE2E.ocr.terminated }));
    await ocr(() => (window.__synclifeE2E.ocr.holdPrepare = true));
    await choose('rota.png', rotaPng());
    await page.waitForFunction((n) => window.__synclifeE2E.ocr.prepares > n, before.prepares, { timeout: 10_000 });
    await page.getByRole('button', { name: 'Cancel' }).click();
    const clicked = Date.now();
    await page.getByRole('status').filter({ hasText: 'Reading stopped. Nothing was saved.' }).waitFor({ timeout: 2000 });
    const waited = Date.now() - clicked;
    await ocr(() => (window.__synclifeE2E.ocr.holdPrepare = false));
    const after = await ocr(() => ({ calls: window.__synclifeE2E.ocr.calls, terminated: window.__synclifeE2E.ocr.terminated }));
    assert(after.terminated === before.terminated + 1, `the preparing worker was terminated (${after.terminated - before.terminated})`);
    assert(after.calls === before.calls, 'the engine never saw the photo');
    assert((await liveUrls()) === 0, 'photo released');
    assert(waited < 1000, `answered ${waited} ms after Cancel`);
  });
  await check(`${tag} time-out, engine failing to start and an unreadable photo each get a plain message`, async () => {
    for (const [mode, expected] of [
      ['engine-timeout', /^Reading “rota\.png” took longer than 2 minutes, so it was stopped\. Nothing was saved\./],
      ['unavailable', /^Text recognition couldn’t start on this device, so the photo wasn’t read\. Nothing was uploaded\./],
      ['invalid', /^“rota\.png” couldn’t be read\. Try a clear photo or screenshot of the rota/],
    ]) {
      await setMode(mode);
      await choose('rota.png', rotaPng());
      const text = await alertText();
      assert(expected.test(text), `${mode}: ${text}`);
      assert((await liveUrls()) === 0, `${mode}: photo released`);
    }
  });
  await check(`${tag} a photo too large for this device is refused before it is read`, async () => {
    const calls = await ocr(() => window.__synclifeE2E.ocr.calls);
    const huge = Buffer.from(rotaPng());
    huge.writeUInt32BE(10_000, 16);
    huge.writeUInt32BE(10_000, 20);
    await setMode('sample');
    await choose('huge.png', huge);
    const text = await alertText();
    assert(/^“huge\.png” is too large to read on this device/.test(text), text);
    assert((await ocr(() => window.__synclifeE2E.ocr.calls)) === calls, 'the engine never saw it');
  });
  await check(`${tag} importing from a photo: the original is discarded after review`, async () => {
    await setMode('sample');
    await choose('rota.png', rotaPng());
    await page.waitForSelector('.rv-list', { timeout: 10_000 });
    await page.getByRole('button', { name: 'Import 5 Shifts' }).click();
    await page.getByText(/Rota imported into Jamie Work/).waitFor({ timeout: 5000 });
    assert(/original image has been discarded from this device/.test(await page.locator('.done-body').innerText()), 'discard stated');
    assert((await liveUrls()) === 0, 'photo released');
    await page.getByRole('button', { name: 'Undo import' }).click();
    await page.locator('.toast').filter({ hasText: 'Import undone. Your calendar is back as it was.' }).waitFor({ timeout: 5000 });
  });
  await check(`${tag} no console or page errors`, async () => assert(errors.length === 0, errors.join(' | ')));
  await context.close();
}

// ---------------------------------------------------------------- New screen states (sprint 4; baseline proposals)
for (const scheme of ['dark', 'light']) {
  console.log(`\nNew screen states (${scheme}): stay signed in, session ended, leave in the editor`);
  const { page, context, errors } = await newPage({ width: 1440, height: 900, scheme, at: '/__e2e-states/' });
  const tag = `[states ${scheme}]`;
  const field = (label) => page.getByLabel(label, { exact: true });
  const account = () => page.getByRole('region', { name: 'Account and household' });
  await check(`${tag} a household server on protected storage offers "Stay signed in", off by default`, async () => {
    await nav(page, 'Settings');
    await account().getByRole('button', { name: 'Change' }).click();
    await page.getByRole('group', { name: 'Connect to' }).getByRole('button', { name: 'Household server' }).click();
    await field('Server address').fill('https://calendar.example.invalid');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByText('Household server: calendar.example.invalid').waitFor({ timeout: 5000 });
    const sw = page.getByRole('switch', { name: 'Stay signed in on this device' });
    assert((await sw.getAttribute('aria-checked')) === 'false', 'off by default');
    assert(/secure storage/.test(await page.locator('#stay-signed-in-hint').innerText()), 'says where it is kept');
  });
  await page.mouse.move(0, 0);
  await shot(page, `desktop-${scheme}-21-server-sign-in`);
  await check(`${tag} the demo never offers it`, async () => {
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByRole('group', { name: 'Connect to' }).getByRole('button', { name: 'Demo' }).click();
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor();
    assert((await page.getByRole('switch', { name: 'Stay signed in on this device' }).count()) === 0, 'not in the demo');
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByRole('button', { name: 'Back' }).click();
    await account().waitFor();
  });
  await check(`${tag} an ended session opens Sign in with what happened and what is kept`, async () => {
    await page.evaluate(() => window.__synclifeE2E.dispatch({ type: 'sessionEnded', ended: { name: 'Jamie', pending: 1 } }));
    const note = page.getByRole('status').filter({ hasText: 'Your session on this device has ended.' });
    await note.waitFor({ timeout: 5000 });
    assert(/Sign in again as Jamie to carry on\. 1 change waiting on this device is kept and will sync after you sign in\./.test(await note.innerText()), await note.innerText());
  });
  await page.mouse.move(0, 0);
  await shot(page, `desktop-${scheme}-22-session-ended`);
  await page.evaluate(() => {
    window.__synclifeE2E.dispatch({ type: 'sessionEnded', ended: null });
    window.__synclifeE2E.dispatch({ type: 'showAuth', screen: null });
  });
  await check(`${tag} the editor offers Work or Leave on my work calendar, and the confirmation only for all-day leave`, async () => {
    await nav(page, 'Calendar');
    await page.getByRole('button', { name: 'New Event' }).click();
    await page.waitForSelector('dialog.sheet[open]');
    assert((await page.getByRole('group', { name: 'Type' }).count()) === 0, 'not for Family');
    await page.getByLabel('Title').fill('Annual leave');
    await page.locator('dialog.sheet select').selectOption({ label: 'Jamie Work' });
    await page.getByRole('group', { name: 'Type' }).getByRole('button', { name: 'Leave' }).click();
    assert((await page.getByRole('switch', { name: 'This leave replaces my shifts on these days' }).count()) === 0, 'timed leave: no confirmation');
    await page.getByRole('switch', { name: 'All day' }).click();
    const covers = page.getByRole('switch', { name: 'This leave replaces my shifts on these days' });
    assert((await covers.getAttribute('aria-checked')) === 'false', 'never assumed');
  });
  await shot(page, `desktop-${scheme}-23-editor-leave`);
  await check(`${tag} confirmed all-day leave is saved to my work calendar`, async () => {
    await page.getByRole('switch', { name: 'This leave replaces my shifts on these days' }).click();
    await page.getByRole('button', { name: 'Add event' }).click();
    await page.waitForSelector('dialog.sheet:not([open])', { state: 'attached' });
    await page.locator('.toast').filter({ hasText: 'Added “Annual leave” in Jamie Work' }).waitFor({ timeout: 5000 });
  });
  await check(`${tag} no console or page errors`, async () => assert(errors.length === 0, errors.join(' | ')));
  await context.close();
}

// ---------------------------------------------------------------- Accessibility: keyboard, dialogs, reflow (ISS-061)
if (runA11y) {
  console.log('\nAccessibility: auditor self-test, keyboard, dialogs, reflow');
  {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await check('[a11y] the auditors detect planted defects (so a clean result means something)', async () => {
      await page.setContent(`<!doctype html><html><body style="background:#ffffff">
        <main><h1>Title</h1><h3>Skipped a level</h3>
        <p style="color:#777777;background:#888888">low contrast</p>
        <p style="color:#ffffff;background-image:linear-gradient(#000000,#ffffff)">white on a gradient that ends white</p>
        <p style="color:#111111">fine text</p>
        <button></button><button aria-label="Named"></button>
        <div style="transition:opacity 2s">moves</div>
        <button disabled style="color:#cccccc">disabled is exempt</button></main></body></html>`);
      const c = await auditContrast(page);
      const s = await auditStructure(page);
      const n = await auditNames(page);
      const m = await auditMotion(page);
      assert(c.failures.some((f) => f.text === 'low contrast' && f.ratio < 1.5), JSON.stringify(c.failures));
      assert(c.failures.some((f) => f.text.startsWith('white on a gradient')), 'gradient worst case');
      assert(!c.failures.some((f) => f.text === 'fine text' || f.text.startsWith('disabled')), 'no false positives');
      assert(s.issues.some((i) => /skips from h1/.test(i)), s.issues.join('|'));
      assert(n.unnamed.length === 1 && n.unnamed[0] === '- button', n.unnamed.join('|'));
      assert(m.moving.some((x) => /transition 2s/.test(x)), m.moving.join('|'));
      await page.setContent(`<!doctype html><html><body style="background:#fff"><main><h1>x</h1><p style="color:#eeeeee">behind the dialog</p>
        <dialog id="d"><p style="color:#111">inside</p></dialog></main></body></html>`);
      await page.evaluate(() => document.getElementById('d').showModal());
      assert((await auditContrast(page)).failures.length === 0, 'content behind a modal dialog is not audited');
    });
    await context.close();
  }

  const { page, context, errors } = await newPage({ width: 1440, height: 900, scheme: 'dark' });
  const stops = [];
  /** Presses Tab until `match(focus)`; every stop on the way must show a focus indicator. */
  const tabTo = async (match, max = 90, key = 'Tab') => {
    for (let i = 0; i < max; i++) {
      await page.keyboard.press(key);
      const f = await focusInfo(page);
      if (f.tag !== 'body') stops.push(f);
      if (match(f)) return f;
    }
    throw new Error(`not reached in ${max} presses`);
  };
  const toast = (text) => page.locator('.toast').filter({ hasText: text });
  await check('[keyboard] the first Tab shows "Skip to main content", which moves focus to the main area', async () => {
    const f = await tabTo(() => true, 1);
    assert(f.label === 'Skip to main content', f.label);
    const box = await page.locator('.skip-link').boundingBox();
    assert(box && box.width > 40 && box.height > 20 && box.x >= 0 && box.y >= 0, `visible while focused: ${JSON.stringify(box)}`);
    await shot(page, 'desktop-dark-20-skip-link');
    await page.keyboard.press('Enter');
    assert((await page.evaluate(() => document.activeElement?.id)) === 'main', 'focus moved to main');
    assert((await page.evaluate(() => location.hash)) === '#/calendar/month', 'the route is unchanged');
  });
  await check('[keyboard] New Event: open, type, save and get focus back, without a mouse', async () => {
    await page.evaluate(() => document.activeElement?.blur());
    await tabTo((f) => f.label === 'New Event');
    await page.keyboard.press('Enter');
    await page.waitForSelector('dialog.sheet[open]');
    const inside = await focusInfo(page);
    assert(inside.inDialog, `focus moved into the dialog (${inside.selector})`);
    await tabTo((f) => /Title/.test(f.label) || f.selector.includes('input'), 10);
    await page.keyboard.type('Keyboard plan');
    await tabTo((f) => f.label === 'Add event', 30);
    await page.keyboard.press('Enter');
    await page.waitForSelector('dialog.sheet:not([open])', { state: 'attached' });
    await toast('Added “Keyboard plan”').waitFor({ timeout: 5000 });
    assert((await focusInfo(page)).label === 'New Event', 'focus returned to New Event');
  });
  await check('[keyboard] event dialog: focus stays inside while open (no trap: Escape closes), then returns to the event', async () => {
    await page.evaluate(() => document.activeElement?.blur());
    const opener = await tabTo((f) => f.selector.includes('button.pill') && /Sam – Late Shift/.test(f.label));
    await page.keyboard.press('Enter');
    await page.waitForSelector('dialog.sheet[open]');
    const seen = new Set();
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press(i < 14 ? 'Tab' : 'Shift+Tab');
      const f = await focusInfo(page);
      if (f.tag === 'body') continue;
      assert(f.inDialog, `focus left the open dialog: ${f.selector}`);
      assert(f.indicator && f.visible, `no visible focus on ${f.selector} "${f.label}"`);
      seen.add(f.selector + f.label);
    }
    assert(seen.size >= 2, 'Tab moves between the dialog’s controls');
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog.sheet:not([open])', { state: 'attached' });
    const back = await focusInfo(page);
    assert(back.label === opener.label, `focus returned to "${back.label}"`);
  });
  await check('[keyboard] Rota Import sample: read, import and undo by keyboard alone', async () => {
    await page.evaluate(() => document.activeElement?.blur());
    await tabTo((f) => f.label === 'Rota Import');
    await page.keyboard.press('Enter');
    await tabTo((f) => f.label === 'Try the sample rota');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.rv-list', { timeout: 10_000 });
    await tabTo((f) => f.label === 'Import 5 Shifts', 120);
    await page.keyboard.press('Enter');
    await page.getByText(/Rota imported into Jamie Work/).waitFor({ timeout: 5000 });
    await tabTo((f) => f.label === 'Undo import', 60);
    await page.keyboard.press('Enter');
    await toast('Import undone. Your calendar is back as it was.').waitFor({ timeout: 5000 });
  });
  await check('[keyboard] every focus stop on these paths draws a visible focus indicator', async () => {
    const bad = stops.filter((f) => !(f.indicator && f.visible)).map((f) => `${f.selector} "${f.label}"`);
    a11yReport.keyboard.push({ stops: stops.length, withoutIndicator: [...new Set(bad)] });
    assert(stops.length > 50 && bad.length === 0, `${stops.length} stops; without a visible indicator: ${[...new Set(bad)].join(' | ')}`);
  });
  await check('[keyboard] no console or page errors', async () => assert(errors.length === 0, errors.join(' | ')));
  await context.close();

  // Mobile: the menu sheet traps nothing and gives focus back; text at 200% reflows without sideways scrolling.
  {
    const { page, context, errors } = await newPage({ width: 390, height: 844, scheme: 'light', mobile: true });
    await page.getByRole('button', { name: 'Sign in or Create Account' }).click();
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Continue as Jamie' }).click();
    await page.locator('.m-topbar-title').waitFor({ timeout: 5000 });
    await check('[keyboard mobile] the menu keeps focus inside while open, closes with Escape, and focus returns to Menu', async () => {
      await page.getByRole('button', { name: 'Menu' }).focus();
      await page.keyboard.press('Enter');
      await page.getByRole('dialog', { name: 'Menu' }).waitFor();
      for (let i = 0; i < 9; i++) {
        await page.keyboard.press(i < 7 ? 'Tab' : 'Shift+Tab');
        const f = await focusInfo(page);
        assert(f.inDialog, `Tab left the open menu: ${f.selector} "${f.label}"`);
        assert(f.indicator && f.visible, `no visible focus on ${f.selector}`);
      }
      await page.keyboard.press('Escape');
      await page.getByRole('dialog', { name: 'Menu' }).waitFor({ state: 'hidden' });
      assert((await focusInfo(page)).label === 'Menu', 'focus back on Menu');
    });
    await check('[keyboard mobile] no console or page errors', async () => assert(errors.length === 0, errors.join(' | ')));
    await context.close();
  }
  // 200 % text (the operating system's largest text sizes) at a phone width: every rem doubles.
  // Every phone screen from first run on, with the app's font and, in Chromium, again with a wider
  // fallback forced (phones and the WebKit CI job have no Inter, ISS-054; a wider font found a
  // button that didn't fit). The fallback must really resolve, or the run fails saying so.
  const FALLBACK_FONT = 'DejaVu Sans';
  for (const font of onChromium ? [null, FALLBACK_FONT] : [null]) {
    const tagR = `[reflow 200% text, 390 px${font ? `, ${font}` : ''}]`;
    const { page, context, errors } = await newPage({ width: 390, height: 844, scheme: 'light', mobile: true });
    await page.getByRole('button', { name: 'Sign in or Create Account' }).waitFor();
    await page.evaluate((f) => {
      const s = [...document.styleSheets].find((x) => x.href?.endsWith('app.css'));
      s.insertRule(':root, :root[data-text-size] { font-size: 200% !important; }', s.cssRules.length);
      if (f) s.insertRule(`*, *::before, *::after { font-family: "${f}" !important; }`, s.cssRules.length);
    }, font);
    if (font) {
      await check(`${tagR} the fallback font resolves on this machine and is wider than the app's`, async () => {
        const w = await page.evaluate((f) => {
          const width = (family) => {
            const c = document.createElement('canvas').getContext('2d');
            c.font = `40px ${family}`;
            return c.measureText('Simulate conflict Household server').width;
          };
          return { forced: width(`"${f}", monospace`), missing: width('"No Such Font 0", monospace'), inter: width('Inter, monospace') };
        }, font);
        assert(w.forced !== w.missing, `"${font}" is not installed here (text measures as the generic fallback, ${w.missing} px): the wider-font reflow run would prove nothing`);
        assert(w.forced > w.inter, `"${font}" (${w.forced} px) is not wider than the app's font (${w.inter} px)`);
      });
    }
    // Against the device width: with mobile emulation an overflowing page widens the layout viewport
    // (innerWidth grows with it), so scrollWidth <= innerWidth would always hold.
    const DEVICE_WIDTH = 390;
    const overflow = () =>
      page.evaluate((limit) => {
        const wide = [];
        for (const el of document.querySelectorAll('body *')) {
          const r = el.getBoundingClientRect();
          if (r.right <= limit + 1 || r.width === 0 || el.closest('[aria-hidden="true"]')) continue;
          // Only the outermost offender of each branch, for a readable report.
          if (el.parentElement && el.parentElement.getBoundingClientRect().right > limit + 1) continue;
          wide.push(`${el.tagName.toLowerCase()}${[...el.classList].slice(0, 2).map((c) => `.${c}`).join('')} (right edge ${Math.round(r.right)} px)`);
        }
        // ISS-064: a main area that scrolls sideways inside itself is sideways scrolling too.
        const scrollers = [];
        for (const el of document.querySelectorAll('body *')) {
          const x = getComputedStyle(el).overflowX;
          if ((x === 'auto' || x === 'scroll') && el.scrollWidth > el.clientWidth + 1) scrollers.push(`${el.tagName.toLowerCase()}${[...el.classList].slice(0, 2).map((c) => `.${c}`).join('')} scrolls sideways (${el.scrollWidth} px in ${el.clientWidth})`);
        }
        return { scroll: document.documentElement.scrollWidth, width: limit, layoutViewport: window.innerWidth, wide: wide.slice(0, 6), scrollers };
      }, DEVICE_WIDTH);
    const connectTo = (label) => page.getByRole('group', { name: 'Connect to' }).getByRole('button', { name: label }).click();
    const screens = [
      ['welcome', async () => {}],
      ['connect', async () => { await page.getByRole('button', { name: 'Sign in or Create Account' }).click(); await page.getByRole('heading', { name: 'Sign in or create an account' }).waitFor(); }],
      ['connect to a household server', async () => connectTo('Household server')],
      ['create account', async () => { await connectTo('Demo (on this device)'); await page.getByRole('button', { name: 'Create Account' }).click(); await page.getByLabel('Your name').waitFor(); }],
      ['set up your household', async () => {
        await page.getByLabel('Your name').fill('Alex');
        await page.getByLabel('Email').fill('alex@example.test');
        await page.getByLabel(/^Password/).first().fill('correct horse battery staple');
        await page.locator('form[aria-label="Create account"] button[type=submit]').click();
        await page.locator('[aria-label="Create a household"]').waitFor({ timeout: 5000 });
      }],
      ['invite code', async () => {
        const form = page.locator('[aria-label="Create a household"]');
        const inputs = form.locator('input');
        for (let i = 0; i < (await inputs.count()); i++) if (!(await inputs.nth(i).inputValue())) await inputs.nth(i).fill('Alex Home');
        await form.locator('button[type=submit]').click();
        await page.getByRole('button', { name: 'Create Invite Code' }).click();
        await page.locator('.acct-code').waitFor({ timeout: 5000 });
      }],
      ['sign in', async () => {
        await page.locator('button.acct-signout').click();
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor();
      }],
      ['month', async () => { await page.getByRole('button', { name: 'Continue as Jamie' }).click(); await page.locator('.m-topbar-title').waitFor({ timeout: 5000 }); }],
      ['agenda', async () => setView(page, 'Agenda')],
      ['availability', async () => setView(page, 'Availability')],
      ['menu', async () => page.getByRole('button', { name: 'Menu' }).click()],
      ['import rota', async () => { await page.keyboard.press('Escape'); await mnav(page, 'Rota Import'); }],
      ['review shifts', async () => { await page.getByRole('button', { name: 'Try the sample rota' }).click(); await page.waitForSelector('.rv-list', { timeout: 10_000 }); }],
      ['settings', async () => { await page.getByRole('button', { name: 'Back to Import Rota' }).click(); await page.getByRole('button', { name: 'Back to calendar' }).click(); await mnav(page, 'Settings'); }],
      ['calendars', async () => { await page.getByRole('button', { name: 'Back to calendar' }).click(); await mnav(page, 'Calendars'); }],
    ];
    for (const [name, go] of screens) {
      await check(`${tagR} ${name}: no sideways scrolling`, async () => {
        await go();
        await page.waitForTimeout(100);
        const o = await overflow();
        const k = knownA11y.reflow?.find((x) => x.screen === name);
        a11yReport.reflow.push({ screen: name, font: font ?? 'app font', ...o, ...(k ? { known: k.reason } : {}) });
        const sideways = o.scroll > o.width || o.scrollers.length > 0;
        if (sideways && k) console.log(`      known (${k.reason}): ${o.scroll} px wide; ${[...o.wide, ...o.scrollers].join('; ')}`);
        assert(!sideways || k, `page is ${o.scroll} px wide on a ${o.width} px screen: ${[...o.wide, ...o.scrollers].join('; ')}`);
      });
    }
    await check(`${tagR} no console or page errors`, async () => assert(errors.length === 0, errors.join(' | ')));
    await context.close();
  }
}

// ---------------------------------------------------------------- Theme: System follows the OS live; choice kept per device
{
  // ---------------------------------------------------------------- the app's own Inter (ISS-054)
  console.log('\nFonts: Inter is the app\'s own, from its origin');
  {
    const { page, context, errors } = await newPage({ width: 1440, height: 900, scheme: 'light' });
    const fontRequests = [];
    page.on('response', (r) => { if (/\.otf$/.test(new URL(r.url()).pathname)) fontRequests.push({ url: r.url(), status: r.status(), type: r.headers()['content-type'] }); });
    await page.reload();
    await page.waitForSelector('.app[aria-busy="false"]');
    await page.evaluate(() => document.fonts.ready);
    await check('[fonts] every Inter face is declared from the app\'s own origin; the ones this screen needs loaded from it', async () => {
      const faces = await page.evaluate(() => [...document.fonts].map((f) => ({ family: f.family.replace(/["']/g, ''), weight: f.weight, status: f.status, display: f.display })));
      assert(faces.length > 0 && faces.every((f) => /^Inter( Display)?$/.test(f.family) && f.display === 'block'), JSON.stringify(faces));
      assert(faces.some((f) => f.family === 'Inter' && f.status === 'loaded') && faces.some((f) => f.family === 'Inter Display' && f.status === 'loaded'), `loaded: ${JSON.stringify(faces.filter((f) => f.status === 'loaded'))}`);
      assert(!faces.some((f) => f.status === 'error'), `a face failed to load: ${JSON.stringify(faces.filter((f) => f.status === 'error'))}`);
      assert(fontRequests.length > 0 && fontRequests.every((r) => r.url.startsWith(`${base}/fonts/`) && r.status === 200), JSON.stringify(fontRequests));
      const sources = await page.evaluate(() => [...document.styleSheets].flatMap((s) => [...s.cssRules]).filter((r) => r.constructor.name === 'CSSFontFaceRule').map((r) => r.style.getPropertyValue('src')));
      assert(sources.length === faces.length && sources.every((src) => /^url\("\.\/fonts\/Inter(Display)?-[A-Za-z]+\.otf"\) format\("opentype"\)$/.test(src)), `sources must be same-origin files, no local() or data: ${sources.join(' | ')}`);
    });
    if (onChromium) {
      await check('[fonts] the text on screen is drawn with those files, not a system font (Chromium reports the font per element)', async () => {
        const cdp = await context.newCDPSession(page);
        await cdp.send('DOM.enable');
        await cdp.send('CSS.enable');
        const { root: doc } = await cdp.send('DOM.getDocument', { depth: 0 });
        const seen = [];
        for (const selector of ['.brand-name', '.period-title', '.nav-item', '.rail-title-btn', 'button.btn']) {
          const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: doc.nodeId, selector });
          assert(nodeId, `no element for ${selector}`);
          const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
          seen.push(`${selector}: ${fonts.map((f) => `${f.postScriptName}${f.isCustomFont ? '' : ' (SYSTEM)'}`).join(', ')}`);
          assert(fonts.length > 0 && fonts.every((f) => f.isCustomFont && /^Inter(Display)?-/.test(f.postScriptName)), seen.at(-1));
        }
        console.log(`      ${seen.join('; ')}`);
      });
      await check(`[fonts] ${noSystemInter ? 'this run has NO system Inter (fontconfig without it): the visual comparison above is of the app\'s own files' : 'system Inter is installed here (run with --no-system-inter to compare without it)'}`, async () => {
        const blank = await context.newPage();
        await blank.goto('about:blank');
        const w = await blank.evaluate(() => {
          const width = (family) => { const c = document.createElement('canvas').getContext('2d'); c.font = `40px ${family}`; return c.measureText('Household calendar 12:30').width; };
          return { inter: width('Inter, monospace'), none: width('"No Such Font 0", monospace') };
        });
        await blank.close();
        if (noSystemInter) assert(w.inter === w.none, `Inter still resolves outside the app (${w.inter} px against ${w.none} px for a missing font)`);
        else assert(w.inter !== w.none, 'expected the baseline renderer\'s system Inter here');
      });
    }
    await check('[fonts] no console or page errors (font-src is the app\'s own origin)', async () => assert(errors.length === 0, errors.join(' | ')));
    await context.close();
  }

  console.log('\nTheme (System / Day / Night)');
  const { page, context, errors } = await newPage({ width: 1440, height: 900, scheme: 'light' });
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
  await nav(page, 'Settings');
  await check('[theme] System follows the operating system live, without a reload', async () => {
    assert((await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'System', pressed: true }).count()) === 1, 'System is the default');
    assert((await theme()) === 'light', 'light OS -> Day palette');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, { timeout: 3000 });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 3000 });
  });
  await check('[theme] an explicit Night choice ignores the OS and survives a reload on this device', async () => {
    await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'Night' }).click();
    await page.emulateMedia({ colorScheme: 'light' });
    assert((await theme()) === 'dark', 'Night stays dark on a light OS');
    await page.reload();
    await page.waitForSelector('.app[aria-busy="false"]');
    assert((await theme()) === 'dark', 'applied before the app loads');
    await nav(page, 'Settings');
    assert((await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'Night', pressed: true }).count()) === 1, 'Night still selected');
    await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'System' }).click();
    assert((await theme()) === 'light', 'back to System');
  });
  await check('[theme] no console or page errors', async () => assert(errors.length === 0, errors.join(' | ')));
  await context.close();
}

// ISS-054: only faces some screen uses are shipped (apps/ui/fonts): every declared face must have loaded somewhere.
{
  const declared = (await readFile(path.join(dist, 'app.css'), 'utf8')).match(/@font-face\{[^}]*\}/g) ?? [];
  const all = declared.map((r) => `${/font-family:"?([^;"]+)"?/.exec(r)?.[1]} ${/font-weight:([^;}]+)/.exec(r)?.[1]}`);
  await check('[fonts] every shipped Inter face is used by some screen of this run', async () => {
    const unused = all.filter((f) => !facesUsed.has(f));
    assert(all.length > 0 && unused.length === 0, `declared ${all.length}; never loaded: ${unused.join(', ') || '-'}; used: ${[...facesUsed].join(', ')}`);
  });
}
await browser.close();
server.close();

const report = { ranAt: new Date().toISOString(), browser: browserName, fixedClock: FIXED_NOW.toISOString(), passed: results.filter((r) => r.ok).length, failed: failures, results, screenshots: shots };
if (runA11y) {
  await mkdir(path.join(root, 'test-results'), { recursive: true });
  await writeFile(path.join(root, `test-results/a11y-report${onChromium ? '' : `-${browserName}`}.json`), JSON.stringify(a11yReport, null, 2));
  const all = Object.values(a11yReport.screens).flatMap((s) => s.contrast.failures);
  console.log(`\nAccessibility: ${Object.keys(a11yReport.screens).length} screens audited; contrast findings: ${all.filter((f) => !f.known).length} new, ${all.filter((f) => f.known).length} known (test-results/a11y-report${onChromium ? '' : `-${browserName}`}.json)`);
}
await mkdir(path.join(root, 'test-results'), { recursive: true });
await writeFile(path.join(root, `test-results/e2e-report${onChromium ? '' : `-${browserName}`}.json`), JSON.stringify(report, null, 2));
if (runVisual) {
  const count = (s) => visual.filter((v) => v.status === s).length;
  const visualReport = { ranAt: report.ranAt, channelThreshold: CHANNEL_THRESHOLD, maxDiffRatio: MAX_DIFF_RATIO, strict: strictVisual, match: count('match'), proposal: count('proposal'), fail: count('fail'), noBaseline: count('no-baseline'), screens: visual };
  await writeFile(path.join(root, 'test-results/visual-report.json'), JSON.stringify(visualReport, null, 2));
  console.log(`\nVisual regression: ${visualReport.match} match the approved baseline, ${visualReport.proposal} match a pending proposal, ${visualReport.fail} differ, ${visualReport.noBaseline} without a baseline`);
}
console.log(`\n${report.passed} passed, ${report.failed} failed${takeShots ? `, ${shots.length} screenshots` : ''}`);
process.exit(failures ? 1 : 0);
