// SYNC LIFE self-hosted sync server: zero third-party runtime dependencies
// (node:http(s) + node:sqlite + node:crypto). Not deployed anywhere; see README.md.
//
//   node --import tsx --disable-warning=ExperimentalWarning backend/server/main.ts --db ./synclife.db
//   node --import tsx backend/server/main.ts backup --db ./synclife.db --out ./synclife-backup.db
//
// Fails closed (SL-SEC-001): an insecure or inconsistent configuration prints every
// problem and exits with status 2 before anything is opened or bound.
import { parseArgs } from 'node:util';
import { DeploymentError } from './deployment';
import { startSyncServer } from './app';
import { openSqliteStore } from './sqlite-store';

const USAGE = `Usage:
  main.ts [serve] --db <file> [--port 8787] [--host 127.0.0.1] [--allow-origin <origin> ...] [--mode local|production] ...

  --mode local (default)   Plain HTTP for this machine (loopback) only. Synthetic data and testing.
      --insecure-local-network   Also allow a non-loopback --host over plain HTTP (testing on a home network only).
  --mode production        Every request must arrive over HTTPS; HSTS is sent. Exactly one of:
      --tls-cert <file> --tls-key <file>   Terminate TLS here (the key file must be chmod 600).
      --trusted-proxy <address|cidr> ...   A TLS-terminating reverse proxy at this address (IPv4 or IPv6).
                                           It must send X-Forwarded-Proto: https and X-Forwarded-For.

  main.ts backup --db <file> --out <new file>`;

const RENAMED: Record<string, string> = {
  '--trust-proxy': '--trust-proxy was replaced by --trusted-proxy <proxy address> (only that address may set X-Forwarded-For) with --mode production.',
  '--hsts': '--hsts was removed: --mode production always sends HSTS, and local mode never does.',
};

function refuse(problems: string[]): void {
  console.error('synclife-server: refusing to start (insecure or inconsistent configuration):');
  for (const p of problems) console.error(`  - ${p}`);
  console.error('See backend/server/README.md, "Deployment modes".');
  process.exitCode = 2;
}

async function main(): Promise<void> {
  const renamed = process.argv.slice(2).filter((a) => a in RENAMED);
  if (renamed.length > 0) return refuse(renamed.map((a) => RENAMED[a]!));
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      strict: true,
      options: {
        db: { type: 'string' },
        port: { type: 'string', default: '8787' },
        host: { type: 'string', default: '127.0.0.1' },
        mode: { type: 'string', default: 'local' },
        'insecure-local-network': { type: 'boolean', default: false },
        'tls-cert': { type: 'string' },
        'tls-key': { type: 'string' },
        'trusted-proxy': { type: 'string', multiple: true, default: [] },
        'allow-origin': { type: 'string', multiple: true, default: [] },
        out: { type: 'string' },
        help: { type: 'boolean', default: false },
      },
    });
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const { values, positionals } = parsed;
  const command = positionals[0] ?? 'serve';
  if (values.help || !values.db || !['serve', 'backup'].includes(command) || positionals.length > 1) {
    console.error(USAGE);
    process.exitCode = values.help ? 0 : 2;
    return;
  }

  if (command === 'backup') {
    if (!values.out) {
      console.error(USAGE);
      process.exitCode = 2;
      return;
    }
    const store = openSqliteStore(values.db);
    try {
      store.backupTo(values.out);
    } finally {
      store.close();
    }
    console.log(JSON.stringify({ event: 'backup_written', out: values.out }));
    return;
  }

  const port = Number(values.port);
  if (!/^\d{1,5}$/.test(values.port) || port > 65535) return refuse([`--port must be 0-65535 (got ${JSON.stringify(values.port)}).`]);
  let server;
  try {
    server = await startSyncServer({
      dbPath: values.db,
      host: values.host,
      port,
      mode: values.mode,
      insecureLocalNetwork: values['insecure-local-network'],
      ...(values['tls-cert'] !== undefined ? { tlsCertFile: values['tls-cert'] } : {}),
      ...(values['tls-key'] !== undefined ? { tlsKeyFile: values['tls-key'] } : {}),
      trustedProxies: values['trusted-proxy'],
      allowedOrigins: values['allow-origin'],
      log: (entry) => console.log(JSON.stringify({ t: new Date().toISOString(), ...entry })),
    });
  } catch (e) {
    if (e instanceof DeploymentError) return refuse(e.problems);
    throw e;
  }
  const d = server.deployment;
  console.log(JSON.stringify({ event: 'listening', url: server.url, mode: d.mode, edge: d.edge, requireHttps: d.requireHttps, hsts: d.hsts }));
  for (const message of d.warnings) console.warn(JSON.stringify({ event: 'warning', message }));
  const stop = () => {
    void server.stop().then(() => process.exit(0));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

main().catch((e: unknown) => {
  console.error(JSON.stringify({ event: 'fatal', error: e instanceof Error ? e.message : String(e) }));
  process.exit(1);
});
