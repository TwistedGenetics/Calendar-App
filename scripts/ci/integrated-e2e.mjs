#!/usr/bin/env node
// Integrated end-to-end test (interim review 2 Dec 2026, priorities 4 and 5).
// The whole application as a user gets it, with nothing simulated:
//   * the installable PWA build (apps/web, its own CSP meta policy, service worker, OCR on),
//   * the real household server (backend/server/main.ts, production mode, HTTPS with a
//     throwaway self-signed certificate, SQLite in a temporary folder),
//   * two separate browser profiles: Jamie and Sam, paired through an invite code.
// It proves, through the UI and the server's HTTP API:
//   1. offline restore: an event with notes and a location, deleted and undone while
//      offline, comes back whole on the server and on the partner's device;
//   2. persistent sign-in: "Stay signed in" survives a reload; without it a reload signs out;
//      only ciphertext is stored, and none of it holds a token;
//   3. revocation: after sign-out the old access token is refused by the server, and the
//      device's stored credentials are gone;
//   4. session isolation: signing in to a second household server never sends anything
//      the first server issued.
// Lead-owned (scripts/ci). Synthetic names and data only. Exit 1 on any failure.
//
//   npm run build && node scripts/ci/integrated-e2e.mjs
//   (Chrome: Playwright's, or SYNCLIFE_CHROME, or /usr/bin/google-chrome)
import { chromium } from 'playwright';
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { mkdtemp, mkdir, readFile, rm, chmod } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = await mkdtemp(path.join(os.tmpdir(), 'synclife-integrated-'));
const children = [];
const results = [];
let failed = false;
const shotDevices = [];
const shotsDir = process.env.SYNCLIFE_INTEGRATED_SHOTS ?? path.join(repo, 'test-results/integrated');

async function check(name, fn) {
  const started = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - started });
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed = true;
    results.push({ name, ok: false, error: String(e?.message ?? e) });
    console.log(`  ✗ ${name}\n      ${String(e?.message ?? e).split('\n').slice(0, 4).join('\n      ')}`);
    await mkdir(shotsDir, { recursive: true }).catch(() => {});
    for (const d of shotDevices) await d.page.screenshot({ path: path.join(shotsDir, `${results.length}-${d.name}.png`) }).catch(() => {});
  }
}
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

// ---------------------------------------------------------------- certificate, PWA build, servers
const certFile = path.join(tmp, 'host.crt');
const keyFile = path.join(tmp, 'host.key');
execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', keyFile, '-out', certFile], { stdio: 'ignore' });
await chmod(keyFile, 0o600);

const uiPort = await freePort();
const serverPorts = [await freePort(), await freePort()];
const uiOrigin = `http://127.0.0.1:${uiPort}`;
const serverOrigins = serverPorts.map((p) => `https://127.0.0.1:${p}`);

const pwaDir = path.join(tmp, 'pwa');
execFileSync(process.execPath, ['--import', 'tsx', 'apps/web/scripts/build.ts', '--out', pwaDir, '--connect-src', serverOrigins.join(',')], { cwd: repo, stdio: 'inherit' });

/** Starts one household server; resolves with its log once it is listening. */
function startServer(port, name) {
  return new Promise((resolve, reject) => {
    const args = ['--import', 'tsx', '--disable-warning=ExperimentalWarning', 'backend/server/main.ts', '--mode', 'production', '--host', '127.0.0.1', '--port', String(port), '--tls-cert', certFile, '--tls-key', keyFile, '--db', path.join(tmp, `${name}.db`), '--allow-origin', uiOrigin];
    const child = spawn(process.execPath, args, { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);
    let out = '';
    const timer = setTimeout(() => reject(new Error(`${name} did not start: ${out}`)), 20_000);
    const onData = (d) => {
      out += d;
      if (out.includes('"event":"listening"')) {
        clearTimeout(timer);
        resolve(child);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`${name} exited with ${code}: ${out}`));
    });
  });
}
await startServer(serverPorts[0], 'server-a');
await startServer(serverPorts[1], 'server-b');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.traineddata': 'application/octet-stream', '.woff2': 'font/woff2', '.txt': 'text/plain' };
const ui = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', uiOrigin);
  const file = path.join(pwaDir, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
  if (!file.startsWith(pwaDir)) return void res.writeHead(403).end();
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' }).end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
});
await new Promise((r) => ui.listen(uiPort, '127.0.0.1', r));

/** Calls the household server's API directly (the test's own client, never a browser). */
function api(origin, method, route, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = https.request(`${origin}${route}`, { method, rejectUnauthorized: false, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(data ? { 'content-type': 'application/json' } : {}) } }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          // not JSON
        }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// ---------------------------------------------------------------- browser
async function launch() {
  const executablePath = process.env.SYNCLIFE_CHROME;
  try {
    return await chromium.launch(executablePath ? { executablePath } : {});
  } catch {
    return await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
  }
}
const browser = await launch();
console.log(`Integrated end-to-end: PWA ${uiOrigin}, household servers ${serverOrigins.join(' and ')}, ${browser.version()}`);

/** One person's device: its own profile (storage, IndexedDB, service worker). */
async function device(name) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'en-GB', timezoneId: 'Europe/London', serviceWorkers: 'allow' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|net::ERR_INTERNET_DISCONNECTED/.test(m.text())) errors.push(`console: ${m.text()}`);
  });
  // Everything the page sends to a household server: [origin, Authorization header, body].
  const sent = [];
  // Every access or refresh token a household server returned to this device: origin -> Set.
  const issued = new Map();
  page.on('request', (r) => {
    const o = new URL(r.url()).origin;
    if (serverOrigins.includes(o)) sent.push({ origin: o, url: r.url(), auth: r.headers().authorization ?? '', body: r.postData() ?? '' });
  });
  page.on('response', async (r) => {
    const o = new URL(r.url()).origin;
    if (process.env.SYNCLIFE_INTEGRATED_DEBUG && serverOrigins.includes(o)) console.log(`      [${name}] ${r.request().method()} ${new URL(r.url()).pathname}${new URL(r.url()).search} -> ${r.status()} ${new URL(r.url()).pathname === "/v1/changes" ? (await r.text().catch(() => "")).slice(0, 300) : ""} ${r.status() >= 400 ? (await r.text().catch(() => '')).slice(0, 200) : ''}`);
    if (!serverOrigins.includes(o) || !/\/v1\/auth\//.test(r.url())) return;
    try {
      const text = await r.text();
      for (const m of text.matchAll(/sl[tr]_[A-Za-z0-9_-]{16,}/g)) {
        if (!issued.has(o)) issued.set(o, new Set());
        issued.get(o).add(m[0]);
      }
    } catch {
      // body not available (redirect or aborted)
    }
  });
  await page.goto(uiOrigin);
  const d = { name, context, page, errors, sent, issued };
  shotDevices.push(d);
  return d;
}

const nav = async (page, label) => page.locator('.sidebar .nav-item', { hasText: new RegExp(`^${label}$`) }).click();
const field = (page, label) => page.getByLabel(label, { exact: true });

/** From whatever the app shows first, to the "Sign in or create an account" screen. */
async function toConnectScreen(page) {
  const heading = page.getByRole('heading', { name: 'Sign in or create an account' });
  for (let i = 0; i < 4 && !(await heading.isVisible()); i++) {
    if (await page.locator('.sidebar').isVisible()) {
      await nav(page, 'Settings');
      await page.getByRole('region', { name: 'Account and household' }).getByRole('button', { name: 'Sign out' }).click();
      await heading.waitFor({ timeout: 15_000 });
    } else if (await page.locator('button.acct-signout').isVisible()) {
      // Signed in, but the household is not set up yet: the account screens' own sign-out link.
      await page.locator('button.acct-signout').click();
      await heading.waitFor({ timeout: 15_000 });
    } else {
      const start = page.getByRole('button', { name: /^(Get Started|Get started|Sign in or create an account|Continue)$/ }).first();
      if (await start.isVisible()) await start.click();
    }
    await page.waitForTimeout(500);
  }
  await heading.waitFor({ timeout: 10_000 });
}

/** Connect to a household server and create an account there. */
async function createAccount(d, origin, { displayName, email, stay }) {
  const { page } = d;
  await toConnectScreen(page);
  await page.getByRole('group', { name: 'Connect to' }).getByRole('button', { name: 'Household server' }).click();
  await field(page, 'Server address').fill(origin);
  await page.getByRole('button', { name: 'Create Account' }).click();
  await field(page, 'Your name').waitFor({ timeout: 10_000 });
  await field(page, 'Your name').fill(displayName);
  await field(page, 'Email').fill(email);
  await field(page, 'Password').fill('synthetic-password-1');
  const staySwitch = page.getByRole('switch', { name: 'Stay signed in on this device' });
  assert(await staySwitch.isVisible(), '"Stay signed in" is offered (PWA with a non-extractable key store)');
  if ((await staySwitch.getAttribute('aria-checked')) !== String(stay)) await staySwitch.click();
  await page.locator('form[aria-label="Create account"]').getByRole('button', { name: /Create/ }).click();
}

const secureStoreDump = (page, dbName = 'synclife-secure') =>
  page.evaluate(
    (dbName) =>
      new Promise((resolve) => {
        const open = indexedDB.open(dbName);
        open.onerror = () => resolve({ error: String(open.error) });
        open.onupgradeneeded = () => {
          // The store did not exist: nothing persisted.
          open.transaction.abort();
          resolve({ stores: [], entries: [] });
        };
        open.onsuccess = () => {
          const db = open.result;
          const stores = [...db.objectStoreNames];
          const entries = [];
          if (!stores.length) return resolve({ stores, entries });
          const tx = db.transaction(stores, 'readonly');
          for (const s of stores) {
            const req = tx.objectStore(s).openCursor();
            req.onsuccess = () => {
              const c = req.result;
              if (!c) return;
              const v = c.value;
              const describe = (x) => (x instanceof CryptoKey ? `CryptoKey(${x.type},extractable=${x.extractable})` : x instanceof ArrayBuffer || ArrayBuffer.isView(x) ? `bytes(${x.byteLength})` : typeof x === 'object' && x ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, describe(y)])) : typeof x === 'string' ? `string(${x.length}):${x.slice(0, 4)}` : String(x));
              entries.push({ store: s, key: String(c.key), value: describe(v), raw: typeof v === 'string' ? v : JSON.stringify(v, (k, y) => (y instanceof ArrayBuffer || ArrayBuffer.isView(y) ? Array.from(new Uint8Array(y.buffer ?? y)) : y)) });
              c.continue();
            };
          }
          tx.oncomplete = () => resolve({ stores, entries });
        };
      }),
    dbName,
  );
/** Every IndexedDB database of the app's origin, with its entries. */
async function allStores(page) {
  const names = (await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name))).filter(Boolean);
  const out = {};
  for (const n of names) out[n] = await secureStoreDump(page, n);
  return out;
}

const jamie = await device('Jamie');
const sam = await device('Sam');

try {
  // ---------------------------------------------------------------- household on server A
  console.log('\nHousehold on server A (HTTPS, SQLite)');
  let inviteCode = '';
  await check('Jamie creates an account on the household server with "Stay signed in" and creates the household', async () => {
    await createAccount(jamie, serverOrigins[0], { displayName: 'Jamie', email: 'jamie@example.invalid', stay: true });
    await field(jamie.page, 'Household name').waitFor({ timeout: 15_000 });
    await field(jamie.page, 'Household name').fill('Synthetic household');
    await jamie.page.locator('[aria-label="Create a household"]').getByLabel('Your work calendar').fill('Jamie Work');
    await jamie.page.locator('[aria-label="Create a household"]').getByRole('button').last().click();
    const codeCard = jamie.page.locator('[aria-label="Invite code"]');
    await codeCard.waitFor({ timeout: 15_000 });
    await codeCard.getByRole('button', { name: 'Create Invite Code' }).click();
    await codeCard.locator('.acct-code').waitFor({ timeout: 15_000 });
    inviteCode = (await codeCard.locator('.acct-code').innerText()).trim();
    assert(/^[A-Z0-9-]{6,}$/.test(inviteCode), `invite code shown: ${JSON.stringify(inviteCode)}`);
  });
  await check('Sam joins with the invite code (no "Stay signed in"), and both see the household', async () => {
    await createAccount(sam, serverOrigins[0], { displayName: 'Sam', email: 'sam@example.invalid', stay: false });
    const join = sam.page.locator('[aria-label="Join your partner"]');
    await join.waitFor({ timeout: 15_000 });
    await join.getByLabel('Invite code').fill(inviteCode);
    await join.getByLabel('Your work calendar').fill('Sam Work');
    await join.getByRole('button').last().click();
    await sam.page.locator('.sidebar').waitFor({ timeout: 15_000 });
    // Jamie's invite screen moves on once Sam has joined (or Jamie continues to the calendar).
    const cont = jamie.page.getByRole('button', { name: 'Check if my partner has joined' });
    for (let i = 0; i < 20 && !(await jamie.page.locator('.sidebar').isVisible()); i++) {
      if (await cont.first().isVisible()) await cont.first().click();
      await jamie.page.waitForTimeout(500);
    }
    await jamie.page.locator('.sidebar').waitFor({ timeout: 15_000 });
  });

  // ---------------------------------------------------------------- 1. offline restore
  console.log('\n1. Offline restore across the integrated application');
  const title = 'Synthetic dinner plan';
  const notes = 'Bring the synthetic dessert. Line two of the notes.';
  const location = '12 Example Street, Testville';
  await check('Jamie adds a family event with notes and a location; it reaches Sam', async () => {
    const page = jamie.page;
    await nav(page, 'Calendar');
    await page.getByRole('button', { name: 'New Event' }).click();
    await page.waitForSelector('dialog.sheet[open]');
    await page.getByLabel('Title').fill(title);
    const cal = page.locator('dialog.sheet[open] select').first();
    const familyValue = await cal.locator('option', { hasText: /family/i }).first().getAttribute('value');
    if (familyValue) await cal.selectOption(familyValue);
    await page.getByLabel('Location').fill(location);
    await page.getByLabel('Notes').fill(notes);
    await page.getByRole('button', { name: 'Add event' }).click();
    await page.waitForSelector('dialog.sheet:not([open])', { state: 'attached' });
    await nav(sam.page, 'Calendar');
    await sam.page.getByText(title).first().waitFor({ timeout: 20_000 });
  });
  let jamieAccess = '';
  await check('Jamie deletes it and undoes the delete while offline: the restore waits as pending, nothing is sent', async () => {
    const page = jamie.page;
    await jamie.context.setOffline(true);
    await page.waitForFunction(() => navigator.onLine === false);
    const sentBefore = jamie.sent.length;
    await page.getByText(title).first().click();
    await page.locator('dialog.sheet[open]').getByRole('button', { name: 'Delete', exact: true }).click();
    const toast = page.locator('.toast').filter({ hasText: `Deleted “${title}”` });
    await toast.waitFor({ timeout: 10_000 });
    await toast.getByRole('button', { name: 'Undo' }).click();
    await page.locator('.sidebar .sync-status').getByText(/change(s)? waiting to sync/).waitFor({ timeout: 10_000 });
    assert(jamie.sent.length === sentBefore, `nothing reached a server while offline (${jamie.sent.length - sentBefore} requests)`);
    jamieAccess = [...(jamie.issued.get(serverOrigins[0]) ?? [])].filter((t) => t.startsWith('slt_')).at(-1) ?? '';
  });
  await check('back online, the delete and the restore replay; the server and Sam have the event whole (notes and location)', async () => {
    const page = jamie.page;
    await jamie.context.setOffline(false);
    await page.waitForFunction(() => document.querySelector('.sidebar .sync-status')?.classList.contains('idle'), null, { timeout: 20_000 });
    // Server truth, through Sam's own access token.
    const samToken = [...sam.sent].reverse().find((s) => s.origin === serverOrigins[0] && s.auth.startsWith('Bearer '))?.auth.slice(7);
    assert(samToken, 'Sam has an access token');
    const q = await api(serverOrigins[0], 'POST', '/v1/events/query', { token: samToken, body: { query: { window: { start: new Date(Date.now() - 40 * 864e5).toISOString(), end: new Date(Date.now() + 40 * 864e5).toISOString() }, includeDeleted: true } } });
    const events = q.json?.value ?? q.json?.events ?? q.json;
    const list = Array.isArray(events) ? events : Array.isArray(events?.events) ? events.events : [];
    const ev = list.find((e) => e.title === title);
    assert(q.status === 200 && ev, `server has the event (${q.status} ${q.text.slice(0, 200)})`);
    assert(!ev.deletedAt, `not deleted on the server (deletedAt ${ev.deletedAt})`);
    assert(ev.notes === notes && ev.location === location, `notes and location kept: ${JSON.stringify({ notes: ev.notes, location: ev.location })}`);
    // Sam's device shows it with the same details.
    await sam.page.getByText(title).first().waitFor({ timeout: 20_000 });
    await sam.page.getByText(title).first().click();
    const sheet = sam.page.locator('dialog.sheet[open]');
    await sheet.waitFor();
    const text = await sheet.innerText();
    assert(text.includes(location) && text.includes('Bring the synthetic dessert.'), `Sam sees notes and location: ${text.slice(0, 300)}`);
    await sheet.getByRole('button', { name: 'Close' }).first().click();
  });

  // ---------------------------------------------------------------- 2. persistent sign-in
  console.log('\n2. Persistent sign-in and credential storage');
  await check('Jamie ("Stay signed in") reloads and is still signed in, without typing anything', async () => {
    await jamie.page.reload();
    await jamie.page.locator('.sidebar').waitFor({ timeout: 20_000 });
    await jamie.page.getByText(title).first().waitFor({ timeout: 20_000 });
    // Still signed in a little later: the resumed session renews and syncs.
    await jamie.page.waitForTimeout(3000);
    assert(await jamie.page.locator('.sidebar').isVisible(), 'still signed in 3 s after the resume');
  });
  await check('stored credentials are ciphertext under non-extractable keys; no token, password or email in clear', async () => {
    const dump = await secureStoreDump(jamie.page);
    assert(!dump.error, dump.error);
    assert(dump.entries.length > 0, `something is persisted: ${JSON.stringify(dump.stores)}`);
    const raw = dump.entries.map((e) => e.raw).join('\n');
    const tokens = [...(jamie.issued.get(serverOrigins[0]) ?? [])];
    assert(tokens.length > 0, 'the test saw tokens being issued');
    for (const t of tokens) assert(!raw.includes(t), 'a token is stored in clear');
    assert(!/sl[tr]_|synthetic-password|jamie@example/.test(raw), 'clear text found in the secure store');
    const keys = dump.entries.map((e) => JSON.stringify(e.value)).filter((v) => v.includes('CryptoKey'));
    assert(keys.length > 0 && keys.every((k) => !/CryptoKey\((private|secret),extractable=true\)/.test(k)), `keys are non-extractable: ${keys.join(' ')}`);
    const all = await allStores(jamie.page);
    const keyDbs = Object.entries(all).filter(([n]) => n.startsWith('synclife-keys-'));
    assert(keyDbs.length > 0 && keyDbs.some(([, d]) => d.entries.length > 0), `a device key is stored: ${Object.keys(all).join(', ')}`);
    // Private and secret keys must be non-extractable (a public key is always extractable in WebCrypto).
    for (const [n, d] of keyDbs) for (const e of d.entries) assert(!/CryptoKey\((private|secret),extractable=true\)/.test(JSON.stringify(e.value)), `${n}: extractable private key ${JSON.stringify(e.value)}`);
    assert(keyDbs.some(([, d]) => d.entries.some((e) => /CryptoKey\(private,extractable=false\)/.test(JSON.stringify(e.value)))), `a non-extractable private key: ${JSON.stringify(keyDbs.map(([, d]) => d.entries.map((e) => e.value)))}`);
    const local = await jamie.page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    assert(!/sl[tr]_/.test(local), 'no token in localStorage or sessionStorage');
  });
  await check('Sam (not "Stay signed in") reloads and has to sign in again; nothing of the session is persisted', async () => {
    const dump = await secureStoreDump(sam.page);
    const raw = dump.entries?.map((e) => e.raw).join('\n') ?? '';
    for (const t of sam.issued.get(serverOrigins[0]) ?? []) assert(!raw.includes(t), 'a token is stored in clear');
    await sam.page.reload();
    await sam.page.getByRole('heading', { name: /Sign in/ }).first().waitFor({ timeout: 20_000 });
    assert(!(await sam.page.locator('.sidebar').isVisible()), 'calendar not shown');
  });

  // ---------------------------------------------------------------- 4. session isolation (before sign-out, so server A's tokens are live)
  console.log('\n4. Session isolation between household servers');
  await check('Jamie connects the same device to a second household server: nothing server A issued is ever sent to server B', async () => {
    const before = jamie.sent.length;
    await nav(jamie.page, 'Settings');
    await jamie.page.getByRole('region', { name: 'Account and household' }).getByRole('button', { name: 'Sign out' }).click();
    await jamie.page.getByRole('heading', { name: 'Sign in or create an account' }).waitFor({ timeout: 15_000 });
    await createAccount(jamie, serverOrigins[1], { displayName: 'Jamie B', email: 'jamie.b@example.invalid', stay: true });
    await field(jamie.page, 'Household name').waitFor({ timeout: 15_000 });
    const toB = jamie.sent.slice(before).filter((s) => s.origin === serverOrigins[1]);
    assert(toB.length > 0, 'requests reached server B');
    const fromA = [...(jamie.issued.get(serverOrigins[0]) ?? [])];
    for (const s of toB) for (const t of fromA) assert(!s.auth.includes(t) && !s.body.includes(t), `server A's token sent to server B: ${s.url}`);
    const sentToA = jamie.sent.slice(before).filter((s) => s.origin === serverOrigins[0] && !/\/v1\/auth\/sign-out/.test(s.url));
    assert(sentToA.every((s) => !(jamie.issued.get(serverOrigins[1]) ?? new Set()).has(s.auth.slice(7))), "server B's token sent to server A");
  });

  // ---------------------------------------------------------------- 3. revocation
  console.log('\n3. Revocation');
  await check("after Jamie signed out of server A, server A refuses Jamie's old access token", async () => {
    assert(jamieAccess, 'an access token of Jamie on server A was seen');
    const r = await api(serverOrigins[0], 'GET', '/v1/session', { token: jamieAccess });
    assert(r.status === 401, `old access token refused: ${r.status} ${r.text.slice(0, 160)}`);
  });
  await check('signing out of server B wipes everything this device stored for it', async () => {
    await toConnectScreen(jamie.page);
    const dump = await secureStoreDump(jamie.page);
    // Every IndexedDB database of the origin (secure store, device keys, sync caches per server) is empty.
    const all = await allStores(jamie.page);
    assert(Object.keys(all).length > 0, 'the app had created IndexedDB databases');
    const left = Object.entries(all).flatMap(([n, d]) => (d.entries ?? []).map((e) => `${n}/${e.store}/${e.key}`));
    assert(left.length === 0, `left on the device after sign-out: ${left.join(', ')}`);
    const raw = JSON.stringify(all);
    for (const t of [...(jamie.issued.get(serverOrigins[1]) ?? []), ...(jamie.issued.get(serverOrigins[0]) ?? [])]) assert(!raw.includes(t), 'token left behind');
    await jamie.page.reload();
    await jamie.page.getByRole('heading', { name: /Sign in/ }).first().waitFor({ timeout: 20_000 });
  });

  await check('no page errors on either device', async () => assert(jamie.errors.length === 0 && sam.errors.length === 0, [...jamie.errors, ...sam.errors].join(' | ')));
} finally {
  await browser.close().catch(() => {});
  ui.close();
  for (const c of children) c.kill('SIGTERM');
  await rm(tmp, { recursive: true, force: true }).catch(() => {});
}

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed} passed, ${results.length - passed} failed`);
process.exit(failed || results.length === 0 ? 1 : 0);
