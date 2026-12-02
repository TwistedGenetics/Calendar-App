// SL-SEC-001 (ISS-038): deployment modes fail closed. The configuration matrix,
// the command line's exit status and message, and request behaviour in production
// (TLS here, or a trusted TLS-terminating proxy): non-HTTPS requests are refused
// and HSTS is sent. Throwaway self-signed certificates are generated per run with
// the openssl CLI into a temporary directory (no key is ever in the repository).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFixtureSeed } from '@synclife/sync';
import { IDS } from '@synclife/contracts/fixtures';
import { startSyncServer } from '../server/app';
import { DeploymentError, resolveDeployment } from '../server/deployment';
import type { DeploymentOptions } from '../server/deployment';
import { TEST_SCRYPT, api, errOf, okValue, startTestServer } from './server-helpers';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dir = mkdtempSync(path.join(tmpdir(), 'synclife-tls-'));

function makeCert(name: string, days = 2): { cert: string; key: string } {
  const cert = path.join(dir, `${name}.crt`);
  const key = path.join(dir, `${name}.key`);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', key, '-out', cert, '-days', String(days), '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost'], { stdio: 'ignore' });
  chmodSync(key, 0o600);
  return { cert, key };
}

const good = makeCert('good');
const other = makeCert('other');
after(() => rmSync(dir, { recursive: true, force: true }));

const resolve = (o: DeploymentOptions) => resolveDeployment(o);
const errors = (o: DeploymentOptions): string[] => {
  const r = resolve(o);
  assert.equal(r.ok, false, `expected a refusal for ${JSON.stringify(o)}`);
  return r.ok ? [] : r.errors;
};

describe('configuration matrix (fail closed)', () => {
  test('local mode: loopback plain HTTP; anything beyond needs an explicit testing flag', () => {
    for (const host of [undefined, '127.0.0.1', '127.0.0.2', '::1', 'localhost']) {
      const r = resolve({ ...(host ? { host } : {}) });
      assert.ok(r.ok, String(host));
      assert.deepEqual([r.value.mode, r.value.edge, r.value.requireHttps, r.value.hsts, r.value.tls], ['local', 'loopback-http', false, false, null]);
    }
    for (const host of ['0.0.0.0', '::', '192.168.1.20', 'fd00::20']) assert.match(errors({ host }).join(' '), /--insecure-local-network/, host);
    const lan = resolve({ host: '192.168.1.20', insecureLocalNetwork: true });
    assert.ok(lan.ok);
    assert.equal(lan.value.edge, 'local-network-http');
    assert.match(lan.value.warnings.join(' '), /Synthetic data and testing only/);
    assert.match(errors({ insecureLocalNetwork: true }).join(' '), /no effect/);
    assert.match(errors({ tlsCertFile: good.cert, tlsKeyFile: good.key }).join(' '), /production settings/);
    assert.ok(resolve({ trustedProxies: ['127.0.0.1'] }).ok, 'a trusted proxy may be used locally (client identity only)');
  });

  test('production needs exactly one HTTPS edge', () => {
    assert.match(errors({ mode: 'production' }).join(' '), /needs HTTPS/);
    assert.match(errors({ mode: 'production', tlsCertFile: good.cert, tlsKeyFile: good.key, trustedProxies: ['127.0.0.1'] }).join(' '), /not both/);
    assert.match(errors({ mode: 'production', trustedProxies: ['127.0.0.1'], insecureLocalNetwork: true }).join(' '), /--mode local only/);
    assert.match(errors({ mode: 'prod' }).join(' '), /must be "local" or "production"/);
    assert.match(errors({ host: 'calendar.example' }).join(' '), /IP address/);
  });

  test('production with TLS here: both files, private key, valid matching unexpired pair', () => {
    const ok = resolve({ mode: 'production', host: '0.0.0.0', tlsCertFile: good.cert, tlsKeyFile: good.key });
    assert.ok(ok.ok, !ok.ok ? ok.errors.join(' ') : '');
    assert.deepEqual([ok.value.edge, ok.value.requireHttps, ok.value.hsts], ['tls', true, true]);
    assert.match(errors({ mode: 'production', tlsCertFile: good.cert }).join(' '), /both --tls-cert/);
    assert.match(errors({ mode: 'production', tlsKeyFile: good.key }).join(' '), /both --tls-cert/);
    assert.match(errors({ mode: 'production', tlsCertFile: path.join(dir, 'missing.crt'), tlsKeyFile: good.key }).join(' '), /cannot read/);
    assert.match(errors({ mode: 'production', tlsCertFile: good.cert, tlsKeyFile: other.key }).join(' '), /do not belong together/);
    const garbage = path.join(dir, 'garbage.key');
    writeFileSync(garbage, 'not a key', { mode: 0o600 });
    assert.match(errors({ mode: 'production', tlsCertFile: good.cert, tlsKeyFile: garbage }).join(' '), /not valid PEM/);
    const loose = makeCert('loose');
    chmodSync(loose.key, 0o644);
    assert.match(errors({ mode: 'production', tlsCertFile: loose.cert, tlsKeyFile: loose.key }).join(' '), /chmod 600/);
    const later = () => new Date(Date.now() + 10 * 86_400_000);
    assert.match(errors({ mode: 'production', tlsCertFile: good.cert, tlsKeyFile: good.key, now: later }).join(' '), /expired/);
  });

  test('production behind a proxy: valid addresses only, never everyone; a wildcard bind is allowed with a warning', () => {
    const ok = resolve({ mode: 'production', trustedProxies: ['127.0.0.1', '::1'] });
    assert.ok(ok.ok);
    assert.deepEqual([ok.value.edge, ok.value.requireHttps, ok.value.hsts, ok.value.trustedProxies.ranges], ['trusted-proxy', true, true, ['127.0.0.1/32', '::1/128']]);
    const wild = resolve({ mode: 'production', host: '::', trustedProxies: ['fd00::1'] });
    assert.ok(wild.ok);
    assert.match(wild.value.warnings.join(' '), /refused/);
    assert.match(errors({ mode: 'production', trustedProxies: ['0.0.0.0/0'] }).join(' '), /every client/);
    assert.match(errors({ mode: 'production', trustedProxies: ['proxy.local'] }).join(' '), /not an IP address/);
    assert.match(errors({ mode: 'production', trustedProxies: ['10.0.0.1/8'] }).join(' '), /host bits/);
  });

  test('origins: exact only; plain-HTTP pages from other machines refused in production; every problem reported at once', () => {
    assert.ok(resolve({ mode: 'production', trustedProxies: ['127.0.0.1'], allowedOrigins: ['https://calendar.example', 'capacitor://localhost', 'https://localhost', 'http://localhost:5173'] }).ok);
    const all = errors({ mode: 'production', host: 'bad host', trustedProxies: ['nope'], allowedOrigins: ['*', 'null', 'http://192.168.1.5:5173'] });
    assert.equal(all.length, 5, all.join('\n'));
    assert.ok(resolve({ allowedOrigins: ['http://192.168.1.5:5173'] }).ok, 'local mode may list a LAN dev origin');
  });

  test('startSyncServer refuses before creating the database', async () => {
    const db = path.join(dir, 'never.db');
    await assert.rejects(startSyncServer({ dbPath: db, host: '0.0.0.0', port: 0 }), (e: unknown) => e instanceof DeploymentError && /insecure-local-network/.test(e.message));
    await assert.rejects(startSyncServer({ dbPath: db, mode: 'production', port: 0 }), DeploymentError);
    assert.equal(existsSync(db), false);
  });
});

describe('command line: exit status 2 and a clear message', () => {
  const run = (args: string[]) =>
    new Promise<{ code: number | null; stderr: string; stdout: string }>((resolveRun) => {
      const child = spawn(process.execPath, ['--import', 'tsx', '--disable-warning=ExperimentalWarning', path.join(ROOT, 'backend/server/main.ts'), ...args], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '';
      let stdout = '';
      child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
      child.stdout.on('data', (d: Buffer) => {
        stdout += d.toString();
        if (stdout.includes('"listening"')) child.kill('SIGTERM');
      });
      child.on('close', (code) => resolveRun({ code, stderr, stdout }));
    });

  test('insecure or inconsistent configurations exit non-zero before opening anything', async () => {
    const db = path.join(dir, 'cli.db');
    const cases: [string[], RegExp][] = [
      [['--db', db, '--host', '0.0.0.0'], /plain HTTP.*--insecure-local-network/s],
      [['--db', db, '--mode', 'production'], /needs HTTPS/],
      [['--db', db, '--mode', 'production', '--tls-cert', good.cert, '--tls-key', other.key], /do not belong together/],
      [['--db', db, '--trust-proxy'], /replaced by --trusted-proxy/],
      [['--db', db, '--hsts'], /always sends HSTS/],
      [['--db', db, '--no-such-flag'], /Unknown option/],
      [['--db', db, '--retention-days', '6'], /retention must be a whole number of days from 7 to 365/],
      [['--db', db, '--retention-days', 'ten'], /--retention-days must be a whole number/],
      [['--db', db, '--access-minutes', '120'], /accessTtlMinutes must be a whole number from 1 to 60/],
      [['--db', db, '--persistent-idle-days', '60', '--persistent-absolute-days', '30'], /persistentIdleDays may not exceed persistentAbsoluteDays/],
    ];
    for (const [args, message] of cases) {
      const r = await run(args);
      assert.equal(r.code, 2, `${args.join(' ')}: ${r.stderr}`);
      assert.match(r.stderr, message, args.join(' '));
      assert.equal(r.stdout.includes('listening'), false);
    }
    assert.equal(existsSync(db), false, 'no database was created');
  });

  test('a valid production configuration starts (TLS on loopback)', async () => {
    const db = path.join(dir, 'cli-ok.db');
    const r = await run(['--db', db, '--port', '0', '--mode', 'production', '--tls-cert', good.cert, '--tls-key', good.key]);
    const line = JSON.parse(r.stdout.split('\n').find((l) => l.includes('"listening"'))!) as { url: string; mode: string; edge: string; requireHttps: boolean; hsts: boolean; sessions: { accessTtlMinutes: number; persistentAbsoluteDays: number }; deletedEventRetentionDays: number };
    assert.match(line.url, /^https:\/\/127\.0\.0\.1:\d+$/);
    assert.deepEqual([line.mode, line.edge, line.requireHttps, line.hsts], ['production', 'tls', true, true]);
    assert.deepEqual([line.sessions.accessTtlMinutes, line.sessions.persistentAbsoluteDays, line.deletedEventRetentionDays], [15, 30, 30], 'the effective defaults are logged');
  });

  test('the owner can set the sign-in lifetimes and the retention period (ADR-020, ADR-021)', async () => {
    const r = await run(['--db', path.join(dir, 'cli-policy.db'), '--port', '0', '--access-minutes', '10', '--persistent-idle-days', '7', '--persistent-absolute-days', '60', '--retention-days', '90']);
    const line = JSON.parse(r.stdout.split('\n').find((l) => l.includes('"listening"'))!) as { sessions: { accessTtlMinutes: number; persistentIdleDays: number; persistentAbsoluteDays: number; sessionIdleHours: number }; deletedEventRetentionDays: number };
    assert.deepEqual(
      [line.sessions.accessTtlMinutes, line.sessions.persistentIdleDays, line.sessions.persistentAbsoluteDays, line.sessions.sessionIdleHours, line.deletedEventRetentionDays],
      [10, 7, 60, 12, 90],
    );
  });
});

/** HTTPS GET with the test CA (Node's fetch has no per-request CA option). */
function httpsGet(url: string, ca: Buffer, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolveGet, reject) => {
    const req = httpsRequest(url, { ca, headers }, (res) => {
      let body = '';
      res.on('data', (d: Buffer) => (body += d.toString()));
      res.on('end', () => resolveGet({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('production request behaviour: TLS here', () => {
  let t: Awaited<ReturnType<typeof startSyncServer>>;
  const ca = readFileSync(good.cert);
  before(async () => {
    t = await startSyncServer({ dbPath: path.join(dir, 'tls.db'), port: 0, mode: 'production', tlsCertFile: good.cert, tlsKeyFile: good.key, scrypt: TEST_SCRYPT, seed: createFixtureSeed() });
  });
  after(async () => {
    await t.stop();
  });

  test('HTTPS is served with HSTS; plain HTTP to the same port gets nothing', async () => {
    assert.match(t.url, /^https:/);
    const health = await httpsGet(`${t.url}/v1/health`, ca);
    assert.equal(health.status, 200);
    assert.equal(health.headers['strict-transport-security'], 'max-age=31536000');
    const token = t.core.auth.issueToken(IDS.jamie);
    const session = await httpsGet(`${t.url}/v1/session`, ca, { authorization: `Bearer ${token}` });
    assert.equal(session.status, 200);
    assert.equal(session.headers['strict-transport-security'], 'max-age=31536000');
    const plain = await fetch(t.url.replace('https:', 'http:') + '/v1/health').then(
      (r) => r.status,
      () => 'refused',
    );
    assert.notEqual(plain, 200);
  });
});

describe('production request behaviour: behind a trusted TLS proxy', () => {
  test('only HTTPS forwarded by a configured proxy is served; HSTS on every response, refusals included', async () => {
    const t = await startTestServer({ mode: 'production', trustedProxies: ['127.0.0.1'] });
    try {
      const token = t.server.core.auth.issueToken(IDS.jamie);
      const refused = async (headers: Record<string, string>, label: string) => {
        const r = await api(t.url, 'GET', '/v1/session', { token, headers });
        const e = errOf(r, 403, 'unknown', label);
        assert.equal(e.reason, 'https_required', label);
        assert.equal(r.headers.get('strict-transport-security'), 'max-age=31536000', label);
      };
      await refused({}, 'no X-Forwarded-Proto');
      await refused({ 'x-forwarded-proto': 'http' }, 'plain HTTP at the proxy');
      await refused({ 'x-forwarded-proto': 'https, http' }, 'a plain hop in the chain');
      const ok = await api(t.url, 'GET', '/v1/session', { token, headers: { 'x-forwarded-proto': 'https', 'x-forwarded-for': '198.51.100.8' } });
      okValue(ok);
      assert.equal(ok.headers.get('strict-transport-security'), 'max-age=31536000');
      const stream = await fetch(`${t.url}/v1/stream`, { headers: { authorization: `Bearer ${token}` } });
      assert.equal(stream.status, 403, 'realtime too');
      await stream.body?.cancel();
      assert.ok(t.logs.some((l) => l.route === 'https_required' && l.status === 403));
    } finally {
      await t.stop();
    }
  });

  test('a direct client cannot claim HTTPS: X-Forwarded-Proto from an unconfigured peer is ignored', async () => {
    const t = await startTestServer({ mode: 'production', trustedProxies: ['192.0.2.1'] });
    try {
      const r = await api(t.url, 'GET', '/v1/health', { headers: { 'x-forwarded-proto': 'https', 'x-forwarded-for': '192.0.2.1' } });
      assert.equal(errOf(r, 403).reason, 'https_required');
    } finally {
      await t.stop();
    }
  });

  test('local mode is unchanged: plain HTTP on loopback, no HSTS', async () => {
    const t = await startTestServer({ seed: false });
    try {
      const r = await api(t.url, 'GET', '/v1/health', { headers: { 'x-forwarded-proto': 'http' } });
      okValue(r);
      assert.equal(r.headers.get('strict-transport-security'), null);
      assert.equal(t.server.deployment.mode, 'local');
    } finally {
      await t.stop();
    }
  });
});
