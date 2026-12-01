// End-to-end smoke tests + screenshot capture for the Phase 1 prototype.
//   npm run build && npm run test:e2e        -> runs interaction checks
//   npm run build && npm run screenshots     -> also writes docs/ui/screenshots/*.png
// The clock is frozen at Tue 1 Dec 2026 10:30 Europe/London so output is reproducible.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
// UI screenshots live with the repository docs (Phase 1 evidence stays frozen in docs/phase-1/).
const shotsDir = path.resolve(root, '../../docs/ui/screenshots');
const takeShots = process.argv.includes('--screenshots');
const FIXED_NOW = new Date('2026-12-01T10:30:00Z'); // GMT in December, so 10:30 London time

if (!existsSync(path.join(dist, 'index.html'))) {
  console.error('dist/ missing - run `npm run build` first.');
  process.exit(1);
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const file = path.join(dist, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
  if (!file.startsWith(dist)) return res.writeHead(403).end();
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

async function launch() {
  try {
    return await chromium.launch();
  } catch {
    return await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
  }
}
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

async function newPage({ width, height, scheme, mobile = false, frame = true }) {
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
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  await page.clock.setFixedTime(FIXED_NOW);
  await page.goto(`${base}/${frame && !mobile ? '?frame=mac' : ''}#/calendar/month`);
  // Calendar data arrives asynchronously from the repository adapter; the shell is aria-busy until then.
  await page.waitForSelector('.app[aria-busy="false"]');
  return { page, context, errors };
}

async function shot(page, name) {
  if (!takeShots) return;
  await page.waitForTimeout(120);
  const file = path.join(shotsDir, `${name}.png`);
  // Toasts are transient confirmations from earlier test steps; keep them out of the reference images.
  await page.screenshot({ path: file, style: '.toast { display: none !important; }' });
  shots.push(path.relative(root, file));
}

async function nav(page, label, mobile) {
  if (mobile) await page.locator('.bottom-nav button', { hasText: label }).click();
  else await page.locator('.sidebar .nav-item', { hasText: label }).click();
}

async function setView(page, label) {
  await page.getByRole('group', { name: 'Calendar view' }).getByRole('button', { name: label, exact: true }).click();
}

if (takeShots) await mkdir(shotsDir, { recursive: true });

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
  });
  await check(`[${scheme}] three calendars with ownership indicators`, async () => {
    const names = await page.locator('.cal-toggle-name').allInnerTexts();
    assert(names.join('|') === 'Jamie Work|Sam Work|Family', names.join('|'));
    const meta = await page.locator('.cal-toggle-meta').allInnerTexts();
    assert(/Owner/.test(meta[0]) && /View only/.test(meta[1]) && /Shared/.test(meta[2]), meta.join(' / '));
  });
  await check(`[${scheme}] right rail shows Upcoming and Together Time`, async () => {
    assert(await page.locator('#up-title').isVisible(), 'Upcoming visible');
    assert(await page.locator('#tt-title').isVisible(), 'Together visible');
    assert((await page.locator('.tt-window').count()) > 0, 'at least one free window');
  });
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

  await setView(page, 'Week');
  await check(`[${scheme}] week view shows Mon 30 Nov - Sun 6 Dec`, async () => {
    const title = await page.locator('.period-title').innerText();
    assert(title.includes('30 Nov') && title.includes('6 Dec 2026'), title);
    assert((await page.locator('.tg-event').count()) > 5, 'timed events drawn');
    assert(await page.locator('.now-line').isVisible(), 'current-time line visible');
  });
  await shot(page, `${p}-02-week`);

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
      await page.locator('.tg-col').nth(1).locator('.tg-event').first().focus();
      const start = await where();
      await page.keyboard.press('ArrowDown');
      const down = await where();
      assert(down.event && down.col === 1 && down.label !== start.label, `next event the same day: ${JSON.stringify(down)}`);
      await page.keyboard.press('ArrowRight');
      const right = await where();
      assert(right.event && right.col === 2, `nearest event the next day: ${JSON.stringify(right)}`);
    });
  }

  await setView(page, 'Day');
  await check(`[${scheme}] day view shows side-by-side calendar lanes`, async () => {
    const lanes = await page.locator('.tg-lane-head .name').allInnerTexts();
    assert(lanes.join('|') === 'Jamie Work|Sam Work|Family', lanes.join('|'));
  });
  await shot(page, `${p}-03-day`);

  await setView(page, 'Agenda');
  await check(`[${scheme}] agenda lists upcoming days`, async () => {
    assert((await page.locator('.agenda-day').count()) >= 10, 'agenda days');
    assert((await page.locator('.agenda-day.today').count()) === 1, 'today group');
  });
  await shot(page, `${p}-04-agenda`);

  await check(`[${scheme}] search filters events`, async () => {
    await page.locator('[data-shortcut="search"]').fill('dentist');
    const titles = await page.locator('.event-row .title').allInnerTexts();
    await page.locator('[data-shortcut="search"]').fill('');
    assert(titles.length >= 1 && titles.every((t) => /dentist/i.test(t)), titles.join(','));
  });

  await setView(page, 'Month');
  await check(`[${scheme}] permissions: Jamie cannot edit Sam's shift`, async () => {
    await page.locator('.month-grid .pill', { hasText: 'Late' }).first().click();
    await page.waitForSelector('dialog.sheet[open]');
    const banner = await page.locator('.perm-banner').innerText();
    assert(/View only/.test(banner), banner);
    assert(await page.getByRole('button', { name: 'Edit' }).isDisabled(), 'Edit disabled');
    assert(await page.getByRole('button', { name: 'Delete' }).isDisabled(), 'Delete disabled');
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
    await page.locator('[data-shortcut="search"]').fill('Prototype test dinner');
    const found = await page.locator('.event-row .title').allInnerTexts();
    await page.locator('[data-shortcut="search"]').fill('');
    await setView(page, 'Month');
    assert(found.length === 1 && found[0] === 'Prototype test dinner', `search found ${found.join(',')}`);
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

  await nav(page, 'Together Time');
  await check(`[${scheme}] Together Time: 14-day timeline, unknown (not free) after rota coverage`, async () => {
    assert((await page.locator('.tl-row').count()) === 14, 'fourteen rows');
    const unknown = await page.locator('.tl-unknown').count();
    assert(unknown === 1, `expected Mon 14 Dec unknown, got ${unknown} unknown rows`);
    assert(await page.locator('#best-title').isVisible(), 'best windows');
  });
  await shot(page, `${p}-06-together`);

  await nav(page, 'Scan Rota');
  await check(`[${scheme}] rota upload offers camera, file and sample`, async () => {
    assert(await page.getByRole('button', { name: 'Take photo' }).isVisible(), 'camera button');
    assert(await page.getByRole('button', { name: 'Choose file' }).isVisible(), 'file button');
    const accept = await page.locator('input[type=file]').first().getAttribute('accept');
    assert(accept === 'image/*,application/pdf', accept);
  });
  await shot(page, `${p}-07-rota-upload`);

  await check(`[${scheme}] rejects unsupported file types`, async () => {
    await page.locator('input[type=file]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('E L N') });
    assert(await page.getByRole('alert').isVisible(), 'error alert');
  });

  await page.getByRole('group', { name: 'Switch demo user' }).getByRole('button', { name: 'Sam' }).click();
  await page.getByRole('button', { name: 'Try the synthetic sample rota' }).click();
  await page.waitForSelector('.review-table', { timeout: 10_000 });
  await check(`[${scheme}] review (as Sam): additions, change, cancellation and blockers`, async () => {
    const head = await page.locator('.review-head').innerText();
    assert(/14 days found/.test(head), head);
    assert(/1 changed/.test(head), head);
    assert(/1 not on new rota/.test(head), head);
    assert(/3 need your answer/.test(head), head);
    assert(await page.getByRole('button', { name: /^Import/ }).isDisabled(), 'import blocked');
  });
  await page.locator('.review-table tbody tr:not(.note-row)').nth(4).click();
  await shot(page, `${p}-08-rota-review`);

  await check(`[${scheme}] resolving answers enables import, import and undo work`, async () => {
    const rows = page.locator('.review-table tbody tr:not(.note-row)');
    await rows.nth(5).getByRole('button', { name: 'Remove' }).click();
    const endInput = rows.nth(8).getByLabel(/^End for /);
    await endInput.fill('15:00');
    await endInput.press('Enter');
    await rows.nth(13).getByLabel(/^Shift code for /).selectOption('N');
    const btn = page.getByRole('button', { name: /^Import/ });
    assert(await btn.isEnabled(), 'import enabled once answered');
    await btn.click();
    await page.getByText(/Rota imported into Sam Work/).waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: 'Undo import' }).click();
    await page.getByText('Import undone').first().waitFor({ timeout: 5000 });
  });

  await page.getByRole('group', { name: 'Switch demo user' }).getByRole('button', { name: 'Jamie' }).click();
  await nav(page, 'Calendars');
  await check(`[${scheme}] calendars: ownership matrix and colour customisation`, async () => {
    const card = page.locator('.cal-card', { hasText: 'Sam Work' });
    assert(/You: View only/.test(await card.locator('.cal-card-head .badge').innerText()), 'Jamie is view-only on Sam Work');
    assert(await card.getByLabel('Name').isDisabled(), 'rename disabled for non-owner');
    const famCard = page.locator('.cal-card', { hasText: 'Shared household calendar' });
    await famCard.getByRole('button', { name: 'Use #E2A336' }).click();
    const colour = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--cal-family').trim());
    assert(colour.toUpperCase() === '#E2A336', colour);
    await famCard.getByRole('button', { name: 'Default' }).click();
  });
  await shot(page, `${p}-09-calendars`);

  await nav(page, 'Settings');
  await check(`[${scheme}] settings: explicit theme override`, async () => {
    const other = scheme === 'dark' ? 'Light' : 'Dark';
    await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: other }).click();
    const applied = await page.evaluate(() => document.documentElement.dataset.theme);
    await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'System' }).click();
    assert(applied === other.toLowerCase(), applied);
  });
  await shot(page, `${p}-10-settings`);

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
    await shot(page, `${p}-11-sync-offline`);
    await check(`[${scheme}] rota import while offline is refused with an accessible message`, async () => {
      // Each demo user is a separate device: take Sam's offline too, then try an import.
      await page.getByRole('group', { name: 'Switch demo user' }).getByRole('button', { name: 'Sam' }).click();
      await nav(page, 'Settings');
      await page.getByRole('switch', { name: 'Simulate offline' }).click();
      await nav(page, 'Scan Rota');
      await page.getByRole('button', { name: 'Try the synthetic sample rota' }).click();
      await page.waitForSelector('.review-table', { timeout: 10_000 });
      const rows = page.locator('.review-table tbody tr:not(.note-row)');
      for (const i of [5, 8, 13]) await rows.nth(i).getByLabel(/^Include /).uncheck();
      await page.getByRole('button', { name: /^Import/ }).click();
      const alert = page.locator('.review-foot [role="alert"]');
      await alert.waitFor({ timeout: 5000 });
      assert(/offline/i.test(await alert.innerText()), await alert.innerText());
      await nav(page, 'Settings');
      await page.getByRole('switch', { name: 'Simulate offline' }).click();
      await page.getByRole('group', { name: 'Switch demo user' }).getByRole('button', { name: 'Jamie' }).click();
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
    await shot(page, `${p}-12-conflict`);
    await check(`[${scheme}] keeping their version resolves the conflict`, async () => {
      await page.getByRole('button', { name: 'Keep Sam’s' }).click();
      await page.waitForSelector('dialog.sheet:not([open])', { state: 'attached' });
      await page.getByRole('status').filter({ hasText: 'Kept Sam’s version.' }).waitFor({ timeout: 5000 });
      await page.waitForFunction(() => document.querySelector('.sidebar .sync-status')?.classList.contains('idle'), null, { timeout: 5000 });
    });
  }

  await check(`[${scheme}] no console or page errors`, async () => {
    assert(errors.length === 0, errors.join(' | '));
  });
  await context.close();
}

// ---------------------------------------------------------------- Mobile
for (const scheme of ['dark', 'light']) {
  console.log(`\nMobile 390x844 (${scheme})`);
  const { page, context, errors } = await newPage({ width: 390, height: 844, scheme, mobile: true });
  const p = `mobile-${scheme}`;

  await check(`[${scheme}] mobile month with selected-day agenda and bottom nav`, async () => {
    assert(await page.locator('.bottom-nav').isVisible(), 'bottom nav');
    assert((await page.locator('.m-day').count()) >= 35, 'month cells');
    assert((await page.locator('.m-event').count()) > 0, 'selected-day events');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert(!overflow, 'no horizontal overflow');
  });
  await shot(page, `${p}-01-month`);

  await setView(page, 'Agenda');
  await shot(page, `${p}-02-agenda`);
  await setView(page, 'Day');
  await check(`[${scheme}] mobile day view lanes`, async () => {
    assert((await page.locator('.tg-lane-head').count()) === 3, 'three lanes');
  });
  await shot(page, `${p}-03-day`);
  await setView(page, 'Month');

  await page.locator('.m-event').first().click();
  await page.waitForSelector('dialog.sheet[open]');
  await shot(page, `${p}-04-event`);
  await page.getByRole('button', { name: 'Close' }).last().click();

  await nav(page, 'Together', true);
  await check(`[${scheme}] mobile together time`, async () => {
    assert((await page.locator('.tl-row').count()) === 14, 'timeline rows');
  });
  await shot(page, `${p}-05-together`);

  await nav(page, 'Scan', true);
  await check(`[${scheme}] mobile scan offers camera capture`, async () => {
    const capture = await page.locator('input[capture]').getAttribute('capture');
    assert(capture === 'environment', `capture=${capture}`);
    assert(await page.getByRole('button', { name: 'Take photo' }).isVisible(), 'take photo');
  });
  await shot(page, `${p}-06-rota-upload`);
  await page.getByRole('button', { name: 'Try the synthetic sample rota' }).click();
  await page.waitForSelector('.rv-card', { timeout: 10_000 });
  await check(`[${scheme}] mobile review uses editable cards`, async () => {
    assert((await page.locator('.rv-card').count()) === 14, 'fourteen cards');
  });
  await page.locator('#rows-title').scrollIntoViewIfNeeded();
  await shot(page, `${p}-07-rota-review`);

  await nav(page, 'Calendars', true);
  await shot(page, `${p}-08-calendars`);
  await nav(page, 'Settings', true);
  await shot(page, `${p}-09-settings`);

  await check(`[${scheme}] mobile: no console or page errors`, async () => {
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
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert(!overflow, 'no horizontal overflow');
  });
  await shot(page, 'tablet-light-01-month');
  await check('[tablet] no console or page errors', async () => assert(errors.length === 0, errors.join(' | ')));
  await context.close();
}

await browser.close();
server.close();

const report = { ranAt: new Date().toISOString(), fixedClock: FIXED_NOW.toISOString(), passed: results.filter((r) => r.ok).length, failed: failures, results, screenshots: shots };
await mkdir(path.join(root, 'test-results'), { recursive: true });
await writeFile(path.join(root, 'test-results/e2e-report.json'), JSON.stringify(report, null, 2));
console.log(`\n${report.passed} passed, ${report.failed} failed${takeShots ? `, ${shots.length} screenshots` : ''}`);
process.exit(failures ? 1 : 0);
