// Throwaway local PostgreSQL cluster for RLS tests. No network: the server
// listens only on a unix socket inside a fresh temporary directory, which is
// removed on stop. Requires the PostgreSQL server binaries (initdb, pg_ctl) and psql.
import { spawnSync } from 'node:child_process';
import { chownSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export interface Cluster {
  dir: string;
  socketDir: string;
  port: number;
  stop(): void;
}

export interface SqlResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  /** SQLSTATE of the first error, e.g. 42501. */
  code?: string;
  message?: string;
  detail?: string;
  hint?: string;
}

/** Newest installed PostgreSQL server binaries, or PG_BIN if set. */
export function findPgBin(): string | null {
  if (process.env.PG_BIN) return existsSync(path.join(process.env.PG_BIN, 'initdb')) ? process.env.PG_BIN : null;
  const root = '/usr/lib/postgresql';
  if (!existsSync(root)) return null;
  const versions = readdirSync(root)
    .filter((v) => existsSync(path.join(root, v, 'bin', 'initdb')) && existsSync(path.join(root, v, 'bin', 'pg_ctl')))
    .sort((a, b) => Number(b) - Number(a));
  const psql = spawnSync('psql', ['--version'], { encoding: 'utf8' });
  return versions[0] && psql.status === 0 ? path.join(root, versions[0], 'bin') : null;
}

const isRoot = (): boolean => typeof process.getuid === 'function' && process.getuid() === 0;

/** PostgreSQL refuses to run as root, so under root the server runs as the `postgres` OS user. */
function asServerUser(cmd: string, args: string[]) {
  const r = isRoot() ? spawnSync('runuser', ['-u', 'postgres', '--', cmd, ...args], { encoding: 'utf8' }) : spawnSync(cmd, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${path.basename(cmd)} failed (${r.status}): ${r.stderr || r.stdout}`);
  return r;
}

export function startCluster(bin: string): Cluster {
  const dir = mkdtempSync(path.join(tmpdir(), 'synclife-rls-'));
  if (isRoot()) {
    const uid = Number(spawnSync('id', ['-u', 'postgres'], { encoding: 'utf8' }).stdout.trim());
    const gid = Number(spawnSync('id', ['-g', 'postgres'], { encoding: 'utf8' }).stdout.trim());
    chownSync(dir, uid, gid);
  }
  const data = path.join(dir, 'data');
  const port = 55000 + (process.pid % 900);
  let running = false;
  const stop = () => {
    if (running) {
      try {
        asServerUser(path.join(bin, 'pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop']);
      } catch {
        // fall through to removal
      }
      running = false;
    }
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    asServerUser(path.join(bin, 'initdb'), ['-D', data, '-A', 'trust', '-U', 'postgres', '--no-sync', '-E', 'UTF8', '--locale=C']);
    asServerUser(path.join(bin, 'pg_ctl'), [
      '-D',
      data,
      '-l',
      path.join(dir, 'server.log'),
      '-w',
      '-o',
      `-k ${dir} -p ${port} -c listen_addresses='' -c fsync=off -c full_page_writes=off -c synchronous_commit=off`,
      'start',
    ]);
    running = true;
  } catch (e) {
    stop();
    throw e;
  }
  process.once('exit', stop);
  return { dir, socketDir: dir, port, stop };
}

export function runSql(cluster: Cluster, user: string, script: string): SqlResult {
  const r = spawnSync(
    'psql',
    ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', cluster.socketDir, '-p', String(cluster.port), '-U', user, '-d', 'postgres'],
    { input: `\\set VERBOSITY verbose\n${script}`, encoding: 'utf8' },
  );
  const stderr = r.stderr ?? '';
  const err = /ERROR:\s+([0-9A-Z]{5}):\s+(.*)/.exec(stderr);
  const result: SqlResult = { ok: r.status === 0 && !err, stdout: (r.stdout ?? '').trim(), stderr };
  if (err) {
    result.code = err[1];
    result.message = err[2];
    const detail = /DETAIL:\s+(.*)/.exec(stderr);
    const hint = /HINT:\s+(.*)/.exec(stderr);
    if (detail) result.detail = detail[1];
    if (hint) result.hint = hint[1];
  }
  return result;
}

export function applyFile(cluster: Cluster, file: string): void {
  const r = spawnSync(
    'psql',
    ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-h', cluster.socketDir, '-p', String(cluster.port), '-U', 'postgres', '-d', 'postgres', '-f', file],
    { encoding: 'utf8' },
  );
  if (r.status !== 0) throw new Error(`applying ${path.basename(file)} failed: ${r.stderr}`);
}

/** SQL string literal. */
export const lit = (value: string): string => `'${value.replace(/'/g, "''")}'`;
/** jsonb literal. */
export const jsonb = (value: unknown): string => `${lit(JSON.stringify(value))}::jsonb`;
