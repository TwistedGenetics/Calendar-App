// The browser persistent store in real Chrome (ADR-020, ISS-058): IndexedDB holds only
// non-extractable CryptoKeys and AES-GCM ciphertext; values survive a reload; the keys
// cannot be exported; sign-out wipes everything; another origin sees nothing. The page
// runs under the PWA's policy (script-src 'self' only, no eval). Needs Chrome (Playwright's
// Chromium, $SYNCLIFE_CHROME or /usr/bin/google-chrome); skips with a message without it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, type Browser } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const APP = 'https://app.synclife.test';
const OTHER = 'https://other.synclife.test';
const CSP = "default-src 'none'; script-src 'self'; connect-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'";
const SECRET = 'synthetic-refresh-credential-not-real';

let browser: Browser | null = null;
after(async () => {
  await browser?.close();
});

async function launch(): Promise<Browser | null> {
  for (const options of [{}, { executablePath: process.env.SYNCLIFE_CHROME ?? '/usr/bin/google-chrome' }]) {
    try {
      return await chromium.launch(options);
    } catch {
      /* next */
    }
  }
  return null;
}

type Secure = {
  available: boolean;
  protection: string | null;
  get(k: string): Promise<string | null>;
  set(k: string, v: string): Promise<void>;
  clear(): Promise<void>;
  thumbprint(): Promise<string>;
  publicJwk(): Promise<JsonWebKey>;
  sign(bytes: number[]): Promise<number[]>;
  verify(jwk: JsonWebKey, data: number[], sig: number[]): Promise<boolean>;
  rawDump(): Promise<{ name: string; kind: string; extractable?: boolean; bytes?: number[] }[]>;
  tryExport(): Promise<string[]>;
  databases(): Promise<string[]>;
};
declare const secure: Secure;

test('Chrome: persisted values survive a reload as ciphertext; keys non-extractable; sign-out wipes; other origins see nothing', async (t) => {
  browser ??= await launch();
  if (!browser) return t.skip('Chrome not available');
  const harness = (
    await build({ entryPoints: [join(here, 'browser', 'secure-harness.ts')], bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', tsconfig: join(here, '..', '..', '..', 'tsconfig.json') })
  ).outputFiles[0]!.text;
  const context = await browser.newContext();
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if ((url.origin === APP || url.origin === OTHER) && url.pathname === '/') {
      return route.fulfill({ status: 200, headers: { 'content-type': 'text/html', 'content-security-policy': CSP }, body: '<!doctype html><meta charset="utf-8"><script src="/h.js"></script>' });
    }
    if ((url.origin === APP || url.origin === OTHER) && url.pathname === '/h.js') return route.fulfill({ status: 200, headers: { 'content-type': 'text/javascript' }, body: harness });
    return route.abort();
  });
  const page = await context.newPage();
  const violations: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || /Content Security Policy/.test(m.text())) violations.push(m.text());
  });
  await page.goto(`${APP}/`);
  await page.waitForFunction(() => typeof (window as unknown as { secure?: unknown }).secure === 'object');
  assert.deepEqual(await page.evaluate(() => [secure.available, secure.protection]), [true, 'non-extractable-key']);

  const first = await page.evaluate(async (s) => {
    await secure.set('persist:refresh', s);
    await secure.set('sync.session', 'memory-only bearer');
    const data = [1, 2, 3, 4, 5];
    const sig = await secure.sign(data);
    return { thumb: await secure.thumbprint(), jwk: await secure.publicJwk(), data, sig };
  }, SECRET);
  assert.equal(first.sig.length, 64);
  assert.equal(await page.evaluate(([jwk, data, sig]) => secure.verify(jwk, data, sig), [first.jwk, first.data, first.sig] as const), true, 'signature verifies with the public key');

  const dump = await page.evaluate(() => secure.rawDump());
  assert.deepEqual(dump.map((d) => `${d.name}:${d.kind}`).sort(), ['key:aes-gcm:CryptoKey:secret', 'key:device-es256:CryptoKeyPair', 'v:persist:refresh:record']);
  assert.ok(dump.every((d) => d.extractable === undefined || d.extractable === false), 'keys stored non-extractable');
  const record = Buffer.from(dump.find((d) => d.kind === 'record')!.bytes!);
  assert.ok(!record.toString('latin1').includes('synthetic') && !record.toString('latin1').includes('bearer'), 'only ciphertext in IndexedDB');
  assert.deepEqual(await page.evaluate(() => secure.tryExport()), ['aes raw: InvalidAccessError', 'aes jwk: InvalidAccessError', 'private pkcs8: InvalidAccessError', 'private jwk: InvalidAccessError']);

  // Reload: a new page instance, same origin and profile.
  await page.reload();
  await page.waitForFunction(() => typeof (window as unknown as { secure?: unknown }).secure === 'object');
  const reloaded = await page.evaluate(async () => ({ refresh: await secure.get('persist:refresh'), session: await secure.get('sync.session'), thumb: await secure.thumbprint() }));
  assert.deepEqual(reloaded, { refresh: SECRET, session: null, thumb: first.thumb }, 'persisted value and device key survive; memory keys do not');

  // Another origin in the same browser profile: no database, nothing readable.
  const other = await context.newPage();
  await other.goto(`${OTHER}/`);
  await other.waitForFunction(() => typeof (window as unknown as { secure?: unknown }).secure === 'object');
  const seen = await other.evaluate(async () => ({ dbs: await secure.databases(), refresh: await secure.get('persist:refresh'), raw: await secure.rawDump() }));
  assert.deepEqual(seen.raw, [], 'no records visible from another origin');
  assert.equal(seen.refresh, null);
  assert.ok(!seen.dbs.includes('synclife-secure') || seen.raw.length === 0);
  await other.close();

  // Sign-out wipe.
  const wiped = await page.evaluate(async () => {
    await secure.clear();
    return { refresh: await secure.get('persist:refresh'), raw: await secure.rawDump(), thumb: await secure.thumbprint() };
  });
  assert.equal(wiped.refresh, null);
  assert.deepEqual(wiped.raw, [], 'nothing left in IndexedDB after sign-out');
  assert.notEqual(wiped.thumb, first.thumb, 'sign-out gives a new device key');
  assert.deepEqual(violations, [], 'no CSP violations or console errors');
  await context.close();
});
