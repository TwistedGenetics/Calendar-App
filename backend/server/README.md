# SYNC LIFE self-hosted sync server

**Owner:** Stream C (Sync). **Status:** working implementation, **not deployed anywhere**. Nothing here creates a cloud project, account or cost. Synthetic data only in tests.

A small HTTP server that both partners' devices sync through. **No third-party runtime code:** Node's built-in `node:http`, `node:sqlite` and `node:crypto` only. All the rules (who may read or write what, revisions, tombstones, pairing) live in the shared core in `packages/sync/src/core`. The in-process demo backend runs the same core, so the two cannot behave differently.

```
 devices (createRemoteConnection)  --HTTPS-->  [TLS proxy]  --HTTP-->  main.ts
                                                                         |
                       handler.ts  (Web Request -> Response; CORS, limits, rate limits, SSE)
                                                                         |
                       @synclife/sync createSyncCore  (identity, AUTHZ_MATRIX, revisions, pairing)
                                                                         |
                       sqlite-store.ts  (node:sqlite, prepared statements only)
```

| File | What it is |
| --- | --- |
| `main.ts` | Command line: `serve` (default) and `backup`. Refuses an insecure or inconsistent configuration with exit status 2. |
| `deployment.ts` | Deployment modes (`local`, `production`) and every configuration check (SL-SEC-001). |
| `app.ts` | Puts the store, core, password hasher, handler and HTTP(S) server together, after checking the deployment. |
| `handler.ts` | Web-standard `(Request, { ip, secure }) => Response`: routing, strict JSON, body limits, CORS, security headers, HTTPS enforcement and HSTS, rate limits, bounded Server-Sent Events. No Node APIs except hashing, so it can move to a Workers-style runtime. |
| `node-adapter.ts` | Connects the handler to `node:http` or `node:https` (streams request and response bodies with backpressure). |
| `proxy.ts`, `ip.ts` | Trusted proxies and client addresses (SL-SEC-002); IPv4/IPv6 parsing. |
| `sqlite-store.ts` | The `SyncStore` on SQLite: schema, migrations (`PRAGMA user_version`), `VACUUM INTO` backups. |
| `scrypt.ts`, `work-limiter.ts` | Password hashing (scrypt) with bounded concurrency and validated stored records (SL-SEC-003). |
| `rate-limit.ts` | In-memory fixed-window rate limits. |

The HTTP protocol (routes, bodies, status codes) is defined once in `packages/sync/src/http/protocol.ts` and used by both the server and the client.

## Requirements

**Node 22.13 or later** (this repository and CI use 22.23.5). `node:sqlite` exists from 22.5.0 and needs no flag from 22.13.0; it is still marked experimental, so `--disable-warning=ExperimentalWarning` hides the warning. For where to run it, see [docs/sync/HOSTING.md](../../docs/sync/HOSTING.md) (zero-cost options; owner decision).

## Deployment modes (SL-SEC-001: fail closed)

The server refuses to start, with exit status 2 and a list of every problem, on any insecure or inconsistent configuration. It checks before it opens the database or binds a port.

| Mode | Serves | Rules |
| --- | --- | --- |
| `--mode local` (default) | Plain HTTP | For this machine and synthetic data. `--host` must be loopback (`127.0.0.1`, `::1`, `localhost`) unless `--insecure-local-network` says, explicitly, that plain HTTP on the local network is wanted for testing (a warning is printed). No TLS options, no HSTS. |
| `--mode production` | HTTPS only | Exactly one HTTPS edge. **TLS here:** `--tls-cert <file> --tls-key <file>`. Both are required, the key must not be readable by group or others (`chmod 600`), and the pair must be valid PEM, belong together and be within its validity dates. **Or a TLS-terminating proxy:** `--trusted-proxy <address or CIDR>` (repeatable; IPv4, IPv6 or IPv4-mapped; never `/0`). Every request that did not arrive over HTTPS is refused with `403` (`reason: https_required`, code `unknown`, so client queues are kept). Behind a proxy, a request counts as HTTPS only if its TCP peer is a trusted proxy and every `X-Forwarded-Proto` value is `https`. HSTS (`max-age=31536000`) is sent on every response. `--insecure-local-network` is refused. `http://` browser origins are refused unless they are loopback. |

```sh
# This machine only (default: local mode, 127.0.0.1); the database file is created with owner-only permissions
node --import tsx --disable-warning=ExperimentalWarning backend/server/main.ts --port 8787 --db ~/SyncLife/synclife.db

# Production, TLS terminated by the server (for example with certificate files from `tailscale cert`)
node --import tsx --disable-warning=ExperimentalWarning backend/server/main.ts --mode production \
  --host 100.x.y.z --port 8443 --tls-cert ~/SyncLife/host.crt --tls-key ~/SyncLife/host.key --db ~/SyncLife/synclife.db

# Production behind a TLS proxy on the same machine (it must send X-Forwarded-Proto: https and X-Forwarded-For)
node --import tsx --disable-warning=ExperimentalWarning backend/server/main.ts --mode production \
  --trusted-proxy 127.0.0.1 --trusted-proxy ::1 --port 8787 --db ~/SyncLife/synclife.db --allow-origin https://calendar.example
```

- `--allow-origin` lists the exact web origins allowed to call the server from a browser (the dev UI, the PWA's address, `capacitor://localhost` for iOS, `https://localhost` for Android). Never `*` or `null`. Native requests without an `Origin` header are always allowed.
- In the app, point `createRemoteConnection({ baseUrl })` at the server's `https://` address. The client accepts plain `http://` only for this machine, private network addresses and `*.local`, which matches local mode.
- The certificate is read at start: restart the server after renewing it.
- Sprint 2 flags: `--trust-proxy` was replaced by `--trusted-proxy <address>`, and `--hsts` was removed (production mode always sends it). Both are refused with that explanation.
- macOS asks once whether Node may accept incoming connections. Keeping the server running (a `launchd` agent, or a service on a home device) is an owner decision; see HOSTING.md.

### Client addresses behind a proxy (SL-SEC-002)

Forwarded headers are read only when the direct TCP peer is a configured `--trusted-proxy`. `X-Forwarded-For` is walked from the right: trusted hops are skipped, and the first untrusted address, validated with `net.isIP`, is the client. A port, bracket, zone ID, empty element, an overlong value (over 2,048 characters or 32 hops) or anything else malformed falls back to the peer address. From any other peer, forwarded headers are ignored, so a direct client can never choose its rate-limit identity. IPv4-mapped IPv6 addresses count as IPv4. Rate limits group an IPv6 client by its /64.

## Backups

- **Whole database (admin):** a consistent copy while the server runs:
  ```sh
  node --import tsx --disable-warning=ExperimentalWarning backend/server/main.ts backup --db ~/SyncLife/synclife.db --out ~/SyncLife/backup-2026-12-02.db
  ```
  The copy (`VACUUM INTO`) is created with owner-only permissions and refuses to overwrite a file. To restore, stop the server and start it with `--db` pointing at the copy. Keep copies off the Mac too (encrypted disk or encrypted archive); they contain both calendars and the password hashes.
- **Per household (users):** `GET /v1/export` returns a JSON backup of the caller's household (calendars and events including tombstones; no e-mail addresses, password hashes, tokens, invites or logs). `POST /v1/restore` brings the calendars the caller may write (their own work calendar and Family) back to that backup: changed events get a new revision with the backup's content, events added since are soft-deleted (tombstones, so nothing is lost and they can be restored), and the partner's work calendar is left alone (reported as `skippedCalendars`). Server-managed fields (author, timestamps, revision) are never taken from the file. In the app: `connection.backup.exportHousehold()` / `restoreHousehold(backup)`.

## Security model

| Area | What the server does |
| --- | --- |
| Accounts | E-mail + password. Passwords: at least `PASSWORD_MIN_LENGTH` (12) characters, at most 256, NFC-normalised, hashed with **scrypt N=2^17, r=8, p=1** (128 MiB, about 0.3 s per hash on the development machine), 16-byte random salt per password, parameters stored with the hash and upgraded at the next sign-in (best effort). |
| Hashing limits (SL-SEC-003) | At most 2 scrypt hashes run at once and 16 wait; beyond that, sign-in and sign-up get `503` (`reason: server_busy`, `Retry-After`), never an unbounded queue. Input over the cap (1,024 UTF-16 units before normalising, 256 characters, 1,024 UTF-8 bytes) is never hashed. Stored records are parsed strictly: N is a power of two from 2^10 to 2^20; r is at most 32; p is at most 16; memory is at most 256 MiB; total work is bounded; the key is 32 bytes; the salt is 16-64 bytes, in canonical base64url. A corrupt or out-of-range record fails sign-in with the generic `401`, does no hashing, and logs `invalid_password_record` with a reason code only. |
| Sessions | Opaque 256-bit random tokens (`slt_…`); only their SHA-256 is stored. 30-day absolute expiry, revocation on sign-out. Identity and household membership are derived from the token on every request; requests never carry a user ID or role. |
| Generic errors | Wrong password and unknown e-mail give the same `401 invalid_credentials` after the same amount of hashing work. A taken e-mail at sign-up gives a generic refusal (sign-up cannot be fully enumeration-proof without e-mail verification; it is rate limited). |
| Invites | 100 random bits, shown once, stored as SHA-256; single use, 24 h default (5 min to 7 days), one live invite per household; a paired household never takes a third member. |
| Authorisation | `AUTHZ_MATRIX`: both partners read all three calendars; only the owner writes a work calendar; both write Family; outsiders nothing. Optimistic concurrency on every write (no silent last-write-wins), idempotent operation IDs, atomic batches, tombstones instead of deletes, explicit restore. |
| Input | Strict JSON objects only (`Content-Type: application/json`), unknown keys refused at every level, contract validators for every payload, per-route body limits (1 KiB to 16 MiB; 413 beyond), malformed JSON or UTF-8 refused. |
| SQL | Every statement is prepared with `?` parameters; no SQL is built from values. `STRICT` tables, foreign keys, CHECK constraints, a two-member trigger, one-active-membership and one-family-calendar unique indexes. `secure_delete` overwrites deleted content. |
| Rate limits | Sign-in: 20 per 15 min per IP and 5 failures per 15 min per account (then even the right password waits). Sign-up: 5 per hour per IP. Invites (create, accept, revoke): 10 per 15 min per IP and per account. Every request: 1200 per minute per IP. "IP" is the client address described under "Client addresses behind a proxy", and an IPv6 /64 counts as one. Realtime streams: 4 per user (`429`) and 64 in total (`503 server_busy`). `429` with `Retry-After`. In memory, so they reset when the server restarts. |
| Browser access | CORS allow-list of exact origins; no wildcard and no credentials mode (tokens travel in the `Authorization` header, never in cookies or URLs). Requests from other origins get `403`. |
| Headers | `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, and in production `Strict-Transport-Security: max-age=31536000` on every response. |
| Logs | One JSON line per request: method, route template (for example `/v1/events/:id`), status, duration. Never bodies, tokens, e-mail addresses, IP addresses, query strings or calendar content. |
| Realtime (SL-SEC-004) | Server-Sent Events carry only the change cursor (no calendar data); clients then pull. Each stream's queue holds at most one chunk. A change only marks the stream: one notification with the household's latest cursor is sent when the client can take it, at most every 250 ms, so any number of changes costs one small event. A client that cannot take data for 60 s is dropped and its connection cut. Streams end with an `auth` event on sign-out, expiry or removal from the household, and are closed after 1 h. Every ending (client gone, aborted request, sign-out, revocation, lifetime, slow client, shutdown) releases the stream's timers, change subscription and abort listener. |
| Files | Database and backups are created with mode `0600`. Binds to `127.0.0.1` unless `--host` says otherwise; see "Deployment modes". |

Known limits: one server process per database (rate limits, stream notifications and the hashing queue are in memory); no e-mail verification, password reset, password change or account deletion yet (owner decisions, see below); tokens are not rotated during their 30 days; a signed-out device's cache is wiped, but a device that is lost while signed in keeps its cache until the token expires or the partner is removed.

## HTTP API (v1)

Every response body is a contract `Result`: `{ "ok": true, "value": … }` or `{ "ok": false, "error": { "code", "message", "reason"?, "issues"?, "current"? } }`. Status: 400 invalid, 401 not signed in / wrong credentials, 403 not allowed, 404, 409 conflict (body has `current`), 413, 415, 429, 500.

| Method | Path | Body |
| --- | --- | --- |
| POST | `/v1/auth/sign-up` | `{ email, password, displayName }` → `{ token, session }` |
| POST | `/v1/auth/sign-in` | `{ email, password }` → `{ token, session }` |
| POST | `/v1/auth/sign-out` | `{}` |
| GET | `/v1/account` | |
| POST | `/v1/household`, `/v1/household/leave`, `/v1/household/remove-partner` | `{ name, workCalendar, familyCalendar? }`, `{}`, `{}` |
| POST | `/v1/invites`, `/v1/invites/accept`, `/v1/invites/revoke` | `{ ttlMinutes? }`, `{ code, workCalendar }`, `{ code }` |
| GET | `/v1/session`, `/v1/calendars`, `/v1/changes?cursor=…`, `/v1/export` | |
| PATCH | `/v1/calendars/:id` | `{ patch: { name }, meta }` |
| POST | `/v1/events/query` | `{ query }` |
| POST | `/v1/events` | `{ draft, meta }` |
| PATCH | `/v1/events/:id` | `{ patch, meta }` (`null` clears an optional field) |
| POST | `/v1/events/:id/delete`, `/v1/events/:id/restore` | `{ meta }` |
| POST | `/v1/batches` | `{ batch, meta }` (create, update, delete, restore; 1-500 operations, atomic) |
| POST | `/v1/restore` | `{ backup, meta }` |
| GET | `/v1/stream` | Server-Sent Events; resume with `Last-Event-ID` |
| GET | `/v1/health` | no authentication |

## Tests

From the repository root (each test server uses a random port on 127.0.0.1 and a temporary SQLite file that is deleted afterwards; scrypt runs at a low test cost):

```sh
node --import tsx --disable-warning=ExperimentalWarning --test "backend/tests/server-*.test.ts"
node_modules/.bin/tsc --noEmit -p backend/tsconfig.json
```

## Hosting (for the owner to decide; nothing is set up)

See [docs/sync/HOSTING.md](../../docs/sync/HOSTING.md): a zero-cost comparison that does not assume the Mac is always on (terms checked on 2 December 2026). It covers a home device, Oracle Cloud Always Free, Fly.io, Google Cloud, Cloudflare Workers with Durable Objects, Supabase, Render and Deno Deploy.

## Owner decisions needed

1. Hosting: see HOSTING.md (recommended: an always-on home device with Tailscale; fallback: Oracle Cloud Always Free in London).
2. Account lifecycle: password reset (needs e-mail sending: a provider and approval), password change, account deletion and data retention.
3. Session lifetime (30 days now) and whether to add refresh tokens.
4. Whether a removed partner's work-calendar history stays readable to the remaining partner (current behaviour).
