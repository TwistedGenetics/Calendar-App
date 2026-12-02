// SYNC LIFE self-hosted sync server: zero third-party runtime dependencies
// (node:http + node:sqlite + node:crypto). Not deployed anywhere; see README.md.
//
//   node --import tsx --disable-warning=ExperimentalWarning backend/server/main.ts --port 8787 --db ./synclife.db
//   node --import tsx backend/server/main.ts backup --db ./synclife.db --out ./synclife-backup.db
import { parseArgs } from 'node:util';
import { startSyncServer } from './app';
import { openSqliteStore } from './sqlite-store';

const USAGE = `Usage:
  main.ts [serve] --db <file> [--port 8787] [--host 127.0.0.1] [--allow-origin <origin> ...] [--trust-proxy] [--hsts]
  main.ts backup --db <file> --out <new file>`;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      db: { type: 'string' },
      port: { type: 'string', default: '8787' },
      host: { type: 'string', default: '127.0.0.1' },
      'allow-origin': { type: 'string', multiple: true, default: [] },
      'trust-proxy': { type: 'boolean', default: false },
      hsts: { type: 'boolean', default: false },
      out: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  const command = positionals[0] ?? 'serve';
  if (values.help || !values.db || !['serve', 'backup'].includes(command)) {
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
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port must be 0-65535');
  for (const o of values['allow-origin']) {
    if (o === '*' || o === 'null' || !/^[a-z][a-z0-9+.-]*:\/\/[^/\s]+$/i.test(o)) throw new Error(`--allow-origin needs an exact origin such as http://localhost:5173 (got ${JSON.stringify(o)})`);
  }
  const server = await startSyncServer({
    dbPath: values.db,
    host: values.host,
    port,
    allowedOrigins: values['allow-origin'],
    trustProxy: values['trust-proxy'],
    hsts: values.hsts,
    log: (entry) => console.log(JSON.stringify({ t: new Date().toISOString(), ...entry })),
  });
  console.log(JSON.stringify({ event: 'listening', url: server.url }));
  if (!['127.0.0.1', '::1', 'localhost'].includes(values.host)) {
    console.warn(
      JSON.stringify({ event: 'warning', message: 'Listening beyond this machine over plain HTTP. Put the server behind HTTPS (TLS termination) before real use; see backend/server/README.md.' }),
    );
  }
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
