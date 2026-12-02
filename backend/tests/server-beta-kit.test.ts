// The household-server kit for the beta (backend/beta, docs/sync/BETA-SERVER.md): the
// script really starts the server from a settings file, backs it up, refuses a restore
// while it runs, restores, prunes old backups, and writes service files with no
// placeholders or secrets left. Local mode on 127.0.0.1 only; synthetic data.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { api, okValue } from './server-helpers';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = path.join(ROOT, 'backend/beta/synclife-server.sh');
const dir = mkdtempSync(path.join(tmpdir(), 'synclife-kit-'));
const children: ChildProcess[] = [];
after(() => {
  for (const c of children) if (c.exitCode === null) c.kill('SIGKILL');
  rmSync(dir, { recursive: true, force: true });
});

/**
 * Everything the script could write to is pinned inside the temp folder: HOME, XDG_CONFIG_HOME
 * (GitHub runners set it) and TMPDIR. An inherited SYNCLIFE_RESTART_CMD or SYNCLIFE_TAILSCALE_NAME
 * would run commands, so those are set here and the test below checks the script ignores them.
 */
const BASE_ENV: Record<string, string | undefined> = {
  ...process.env,
  HOME: dir,
  XDG_CONFIG_HOME: path.join(dir, '.config'),
  TMPDIR: dir,
  SYNCLIFE_RESTART_CMD: `touch ${path.join(dir, 'inherited-command-ran')}`,
  SYNCLIFE_BACKUP_DIR: path.join(dir, 'inherited-backups'),
  SYNCLIFE_TRUSTED_PROXY: '10.0.0.1',
};
const DB = path.join(dir, 'data', 'synclife.db');
const BACKUPS = path.join(dir, 'data', 'backups');

function settings(extra = ''): string {
  const file = path.join(dir, 'server.env');
  writeFileSync(
    file,
    [
      `SYNCLIFE_DB="${DB}"`,
      'SYNCLIFE_MODE=local',
      'SYNCLIFE_HOST=127.0.0.1',
      'SYNCLIFE_PORT=0',
      `SYNCLIFE_NODE="${process.execPath}"`,
      'SYNCLIFE_ALLOW_ORIGINS="capacitor://localhost https://localhost"',
      'SYNCLIFE_BACKUP_KEEP=2',
      'SYNCLIFE_RETENTION_DAYS=45',
      extra,
    ].join('\n'),
  );
  return file;
}

const run = (args: string[], env: Record<string, string> = {}) =>
  spawnSync('bash', [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', env: { ...BASE_ENV, ...env, SYNCLIFE_ENV: env.SYNCLIFE_ENV ?? settings() } });
const healthOf = async (url: string) => ((await (await fetch(`${url}/v1/health`)).json()) as { value: { status: string } }).value.status;

function serve(): Promise<{ child: ChildProcess; url: string; listening: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [SCRIPT, 'serve'], { cwd: dir, env: { ...BASE_ENV, SYNCLIFE_ENV: settings() }, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);
    let out = '';
    let err = '';
    const timer = setTimeout(() => reject(new Error(`no listening line: ${out} ${err}`)), 20_000);
    child.stdout!.on('data', (d: Buffer) => {
      out += d.toString();
      const line = out.split('\n').find((l) => l.includes('"listening"'));
      if (line) {
        clearTimeout(timer);
        const listening = JSON.parse(line) as Record<string, unknown> & { url: string };
        resolve({ child, url: listening.url, listening });
      }
    });
    child.stderr!.on('data', (d: Buffer) => (err += d.toString()));
    child.on('exit', (code) => reject(new Error(`exited ${code}: ${err}`)));
  });
}
const stop = (child: ChildProcess) =>
  new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
    child.kill('SIGTERM');
  });

describe('beta household-server kit (backend/beta)', () => {
  test('the script is valid bash; without a settings file or database path it refuses with status 2', () => {
    assert.equal(spawnSync('bash', ['-n', SCRIPT]).status, 0);
    const missing = spawnSync('bash', [SCRIPT, 'check'], { encoding: 'utf8', env: { ...BASE_ENV, SYNCLIFE_ENV: path.join(dir, 'nope.env') } });
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /settings file not found/);
    const empty = path.join(dir, 'empty.env');
    writeFileSync(empty, 'SYNCLIFE_MODE=production\n');
    const noDb = spawnSync('bash', [SCRIPT, 'check'], { encoding: 'utf8', env: { ...BASE_ENV, SYNCLIFE_ENV: empty } });
    assert.equal(noDb.status, 2);
    assert.match(noDb.stderr, /SYNCLIFE_DB is not set/);
  });

  test('check prints the exact production command from the settings (TLS, origins, owner decisions)', () => {
    const r = run(['check'], {
      SYNCLIFE_ENV: settings(
        ['SYNCLIFE_MODE=production', 'SYNCLIFE_HOST=100.64.0.1', 'SYNCLIFE_PORT=8787', 'SYNCLIFE_TLS_CERT=/srv/tls/server.crt', 'SYNCLIFE_TLS_KEY=/srv/tls/server.key', 'SYNCLIFE_ACCESS_MINUTES=10'].join('\n'),
      ),
    });
    assert.equal(r.status, 0, r.stderr);
    const line = r.stdout.split('\n').find((l) => l.startsWith('synclife-server: command:'))!;
    for (const part of ['backend/server/main.ts serve', `--db ${DB}`, '--mode production', '--port 8787', '--host 100.64.0.1', '--tls-cert /srv/tls/server.crt --tls-key /srv/tls/server.key', '--allow-origin capacitor://localhost --allow-origin https://localhost', '--access-minutes 10', '--retention-days 45']) {
      assert.ok(line.includes(part), `${part} in ${line}`);
    }
  });

  test('serve starts the real server; backup is a checked 0600 copy; restore is refused while it runs, then works and fences old cursors', async () => {
    const first = await serve();
    const url = first.url;
    assert.equal(first.listening.deletedEventRetentionDays, 45, 'owner settings reach the server');
    assert.equal(await healthOf(url), 'ok');
    // A paired household with one event, through the HTTP API.
    const account = async (email: string, displayName: string) =>
      okValue<{ token: string }>(await api(url, 'POST', '/v1/auth/sign-up', { body: { email, password: 'correct horse battery staple', displayName } })).token;
    const kit = await account('kit@example.test', 'Kit');
    const partner = await account('partner@example.test', 'Partner');
    okValue(await api(url, 'POST', '/v1/household', { token: kit, body: { name: 'Kit household', workCalendar: { name: 'Kit Work', color: '#4389EE' } } }));
    const invite = okValue<{ code: string }>(await api(url, 'POST', '/v1/invites', { token: kit, body: { ttlMinutes: 60 } }));
    okValue(await api(url, 'POST', '/v1/invites/accept', { token: partner, body: { code: invite.code, workCalendar: { name: 'Partner Work', color: '#A16CE5' } } }));
    const family = okValue<{ id: string; kind: string }[]>(await api(url, 'GET', '/v1/calendars', { token: kit })).find((c) => c.kind === 'family')!.id;
    const addEvent = async (title: string) => {
      const id = crypto.randomUUID();
      const draft = { id, calendarId: family, title, kind: 'social', timing: 'timed', start: '2026-12-20T10:00:00Z', end: '2026-12-20T11:00:00Z', zone: 'Europe/London' };
      okValue(await api(url, 'POST', '/v1/events', { token: kit, body: { draft, meta: { operationId: crypto.randomUUID() } } }));
      return id;
    };
    const before = await addEvent('Before the backup (synthetic)');
    assert.equal((statSync(DB).mode & 0o777).toString(8), '600', 'database is owner-only');

    const b = run(['backup']);
    assert.equal(b.status, 0, b.stderr);
    const backup = path.join(BACKUPS, readdirSync(BACKUPS).find((f) => /^synclife-\d{8}T\d{6}Z\.db$/.test(f))!);
    assert.match(b.stdout, /"schemaVersion":2,"users":2/);
    assert.equal((statSync(backup).mode & 0o777).toString(8), '600');
    assert.equal((statSync(BACKUPS).mode & 0o777).toString(8), '700');
    // After the backup: one more event, and a device that has synced it (its cursor is ahead of the backup).
    await addEvent('After the backup (synthetic)');
    const ahead = okValue<{ cursor: string }>(await api(url, 'GET', '/v1/changes', { token: kit })).cursor;

    const refused = run(['restore', backup]);
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /server is running/);
    await stop(first.child);

    // Something changes after the backup; restoring brings the backed-up state back.
    const db = new DatabaseSync(DB);
    db.exec("DELETE FROM sessions; UPDATE users SET display_name = 'Changed'");
    db.close();
    const restored = run(['restore', backup]);
    assert.equal(restored.status, 0, restored.stderr);
    assert.ok(readdirSync(path.dirname(DB)).some((f) => f.startsWith('synclife.db.before-restore-')), 'the replaced database is kept');
    const again = new DatabaseSync(DB, { readOnly: true });
    assert.equal((again.prepare("SELECT display_name AS n FROM users WHERE email = 'kit@example.test'").get() as { n: string }).n, 'Kit');
    again.close();
    const second = await serve();
    assert.equal(await healthOf(second.url), 'ok', 'starts on the restored database');
    // The device's cursor from the replaced database forces a full pull; the full pull matches the backup.
    const stale = await api(second.url, 'GET', `/v1/changes?cursor=${encodeURIComponent(ahead)}`, { token: kit });
    assert.equal(stale.status, 400);
    assert.equal(!stale.body.ok && stale.body.error.reason, 'cursor_expired');
    const full = okValue<{ cursor: string; events: { id: string }[] }>(await api(second.url, 'GET', '/v1/changes', { token: kit }));
    assert.deepEqual(full.events.map((e) => e.id), [before], 'the event made after the backup is gone; the earlier one is back');
    assert.ok(Number(full.cursor.split(':')[1]) > Number(ahead.split(':')[1]), 'new cursors are past every old one');
    // Even after the restored database has moved on, the old cursor never becomes valid again (it would skip changes).
    const addAfter = async () => {
      const draft = { id: crypto.randomUUID(), calendarId: family, title: 'After the restore (synthetic)', kind: 'social', timing: 'timed', start: '2026-12-21T10:00:00Z', end: '2026-12-21T11:00:00Z', zone: 'Europe/London' };
      okValue(await api(second.url, 'POST', '/v1/events', { token: kit, body: { draft, meta: { operationId: crypto.randomUUID() } } }));
    };
    for (let i = 0; i < 3; i++) await addAfter();
    const still = await api(second.url, 'GET', `/v1/changes?cursor=${encodeURIComponent(ahead)}`, { token: kit });
    assert.equal(!still.body.ok && still.body.error.reason, 'cursor_expired', 'still a full pull, never a partial one');
    await stop(second.child);

    const bad = path.join(dir, 'not-a-database.db');
    writeFileSync(bad, 'synthetic: not SQLite');
    assert.equal(run(['restore', bad]).status !== 0, true, 'a file that is not a database is refused');
  });

  test('daily keeps the newest backups only, and never touches other files', () => {
    const old = ['synclife-20260101T000000Z.db', 'synclife-20260102T000000Z.db', 'synclife-20260103T000000Z.db'];
    for (const [i, f] of old.entries()) {
      writeFileSync(path.join(BACKUPS, f), 'old');
      utimesSync(path.join(BACKUPS, f), new Date(Date.UTC(2026, 0, 1 + i)), new Date(Date.UTC(2026, 0, 1 + i)));
    }
    writeFileSync(path.join(BACKUPS, 'keep-me.db'), 'not a dated backup');
    const r = run(['daily']);
    assert.equal(r.status, 0, r.stderr);
    const left = readdirSync(BACKUPS).sort();
    const dated = left.filter((f) => f.startsWith('synclife-'));
    assert.equal(dated.length, 2, `kept ${dated.join(', ')}`);
    assert.ok(!dated.includes(old[0]!) && !dated.includes(old[1]!), 'the oldest went first');
    assert.ok(left.includes('keep-me.db'));
    // SYNCLIFE_* values inherited from the environment are ignored: only the settings file decides.
    assert.equal(existsSync(path.join(dir, 'inherited-backups')), false);
    assert.equal(run(['restart'], { SYNCLIFE_ENV: settings('SYNCLIFE_RESTART_CMD=true') }).status, 0);
    assert.equal(existsSync(path.join(dir, 'inherited-command-ran')), false);
    assert.ok(!run(['check']).stdout.includes('--trusted-proxy'));
  });

  test('install-launchd and install-systemd write complete service files with no placeholders or secrets', () => {
    const l = run(['install-launchd']);
    assert.equal(l.status, 0, l.stderr);
    const agents = path.join(dir, 'Library', 'LaunchAgents');
    const plists = readdirSync(agents);
    assert.deepEqual(plists.sort(), ['com.synclife.server.daily.plist', 'com.synclife.server.plist']);
    const s = run(['install-systemd']);
    assert.equal(s.status, 0, s.stderr);
    const units = path.join(dir, '.config', 'systemd', 'user');
    assert.deepEqual(readdirSync(units).sort(), ['synclife-daily.service', 'synclife-daily.timer', 'synclife-server.service']);
    for (const f of [...plists.map((p) => path.join(agents, p)), ...readdirSync(units).map((u) => path.join(units, u))]) {
      const text = readFileSync(f, 'utf8');
      assert.ok(!text.includes('__'), `${f}: placeholder left`);
      assert.ok(!/slt_|slr_|PRIVATE KEY|password/i.test(text), `${f}: looks like a secret`);
      if (!f.endsWith('.timer')) assert.ok(text.includes(SCRIPT), `${f}: runs the kit script by absolute path`);
    }
    // The property lists parse (Python's plistlib, where Python exists; macOS checks them again at load).
    const py = spawnSync('python3', ['-c', 'import plistlib,sys\nfor f in sys.argv[1:]: plistlib.load(open(f,"rb"))', ...plists.map((p) => path.join(agents, p))]);
    if (!py.error) assert.equal(py.status, 0, py.stderr?.toString());
    assert.equal(run(['install-launchd']).status, 2, 'an existing file is never overwritten');
    assert.ok(existsSync(path.join(dir, 'data', 'logs')), 'log folder created');
  });
});
