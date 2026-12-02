#!/usr/bin/env node
// Real-Safari probe for CI (ISS-061): serves apps/ui/dist on 127.0.0.1 and drives Safari through
// safaridriver with raw WebDriver HTTP (no dependency). Proves the macOS runner can run Safari
// tests; Stream A's smoke suite builds on the same approach.
//   sudo safaridriver --enable && safaridriver -p 4444 &   (done by the CI job)
//   node scripts/ci/safari-probe.mjs [--driver http://127.0.0.1:4444]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const dist = path.resolve('apps/ui/dist');
const driver = process.argv.includes('--driver') ? process.argv[process.argv.indexOf('--driver') + 1] : 'http://127.0.0.1:4444';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };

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

async function wd(method, route, body) {
  const r = await fetch(`${driver}${route}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await r.json();
  if (!r.ok) throw new Error(`${method} ${route}: ${r.status} ${JSON.stringify(json.value ?? json).slice(0, 300)}`);
  return json.value;
}

let id;
let failed = false;
try {
  const session = await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari' } } });
  id = session.sessionId;
  console.log(`safari ${session.capabilities.browserVersion} on ${session.capabilities.platformName}`);
  await wd('POST', `/session/${id}/url`, { url: `${base}/#/calendar/month` });
  let ready = false;
  for (let i = 0; i < 40 && !ready; i++) {
    ready = await wd('POST', `/session/${id}/execute/sync`, { script: 'return !!document.querySelector(\'.app[aria-busy="false"]\')', args: [] });
    if (!ready) await new Promise((r) => setTimeout(r, 250));
  }
  const info = await wd('POST', `/session/${id}/execute/sync`, {
    script: 'return { title: document.title, ua: navigator.userAgent, days: document.querySelectorAll("[data-date]").length, heading: (document.querySelector("h1, h2") || {}).textContent || "" }',
    args: [],
  });
  console.log(JSON.stringify({ ready, ...info }));
  if (!ready) {
    failed = true;
    console.error('the app did not finish loading in Safari');
  }
  const png = await wd('GET', `/session/${id}/screenshot`);
  console.log(`screenshot ${Buffer.from(png, 'base64').length} bytes`);
} catch (e) {
  failed = true;
  console.error(String(e));
} finally {
  if (id) await wd('DELETE', `/session/${id}`).catch(() => {});
  server.close();
}
process.exit(failed ? 1 : 0);
