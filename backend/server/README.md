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
| `sqlite-store.ts` | The `SyncStore` on SQLite: schema, migrations (`PRAGMA user_version`; a backup is written before each upgrade), `VACUUM INTO` backups. |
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

## Sign-in lifetimes and retention (owner decision)

Defaults (see [docs/sync/SESSIONS.md](../../docs/sync/SESSIONS.md) section 1 for the reasons). The effective values are printed in the `listening` log line. A value outside its bounds, or an idle limit above its absolute limit, is refused with exit status 2 before anything is opened.

| Flag | Default | Bounds |
| --- | --- | --- |
| `--access-minutes` | 15 | 1-60 |
| `--persistent-idle-days` | 14 | 1-90 |
| `--persistent-absolute-days` | 30 | 1-365 |
| `--session-idle-hours` | 12 | 1-48 |
| `--session-absolute-hours` | 24 | 1-168 |
| `--retention-days` | 30 | 7-365 |

## Running it for the beta

[docs/sync/BETA-SERVER.md](../../docs/sync/BETA-SERVER.md) is the owner's kit for a two-person beta on an always-on home machine. It covers Tailscale HTTPS, the exact commands, launchd and systemd, pairing, daily backups, restore, upgrades and stopping. The scripts and templates are in `backend/beta/`.

After a whole-database restore (with the server stopped), run `main.ts fence --db <restored> [--previous <replaced>]`; the kit's `restore` does this. It moves each household's change sequence past the replaced database's, and expires every earlier cursor (`cursor_expired`), so devices pull everything again rather than skip changes.

## Database upgrades

The schema version is kept in `PRAGMA user_version`. Version 2 (sprint 4) only adds things: `session_families`, `refresh_tokens`, `sessions.family_id`, `households.purged_seq` and `purged_events`. No row is changed or removed.

At start, an older database is upgraded:
- A complete copy is written first, next to it: `<db>.schema-v1-<timestamp>.bak`, mode `0600`, via `VACUUM INTO`.
- The upgrade then runs in one transaction. Running it again changes nothing.
- A database from a newer server, or an unversioned file that already has tables, is refused and left untouched.

To go back, stop the server and start the older version with `--db` pointing at the `.bak` copy.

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
| Sessions (ADR-020) | Short-lived access tokens (`slt_…`, 256 random bits, **15 min** by default) and, per sign-in, a session family bound to a non-extractable device key with single-use refresh tokens (`slr_…`). Every refresh carries a signed proof from that key and rotates the refresh token; reuse of a spent token, or a refresh without a valid proof, revokes the family. "Stay signed in": 14 days idle, 30 days absolute; otherwise 12 h idle, 24 h absolute (owner decision; flags below). Only SHA-256 hashes of tokens are stored. Sign-out revokes the device's family; leaving or removing a partner revokes all of that person's families. Identity and household membership are derived from the token on every request; requests never carry a user ID or role. Protocol: [docs/sync/SESSIONS.md](../../docs/sync/SESSIONS.md). |
| Deleted events (ADR-021) | A deleted event is kept whole (a tombstone) for the **retention period, 30 days by default** (7-365, `--retention-days`), so it can be restored with every field. Housekeeping (at start and hourly) then purges it: the row and its content are deleted and only its ID is remembered (`purged_events`). Restoring, editing or deleting it afterwards: `404 not_found`, `reason: restore_expired`. Creating an event with that ID: `400`, `reason: id_in_use`. A client whose sync cursor is older than the purge gets `400`, `reason: cursor_expired`, pulls from the start and drops what is no longer there, so a purged event is never brought back. A tombstone that a remaining event still names as its series (`recurrenceOf`) is kept until that event goes too. The period is reported to clients in `Session.retention`. |
| Generic errors | Wrong password and unknown e-mail give the same `401 invalid_credentials` after the same amount of hashing work. A taken e-mail at sign-up gives a generic refusal (sign-up cannot be fully enumeration-proof without e-mail verification; it is rate limited). |
| Invites | 100 random bits, shown once, stored as SHA-256; single use, 24 h default (5 min to 7 days), one live invite per household; a paired household never takes a third member. |
| Authorisation | `AUTHZ_MATRIX`: both partners read all three calendars; only the owner writes a work calendar; both write Family; outsiders nothing. Optimistic concurrency on every write (no silent last-write-wins), idempotent operation IDs, atomic batches, tombstones instead of deletes, explicit restore. |
| Input | Strict JSON objects only (`Content-Type: application/json`), unknown keys refused at every level, contract validators for every payload, per-route body limits (1 KiB to 16 MiB; 413 beyond), malformed JSON or UTF-8 refused. |
| SQL | Every statement is prepared with `?` parameters; no SQL is built from values. `STRICT` tables, foreign keys, CHECK constraints, a two-member trigger, one-active-membership and one-family-calendar unique indexes. `secure_delete` overwrites deleted content. |
| Rate limits | Sign-in: 20 per 15 min per IP and 5 failures per 15 min per account (then even the right password waits). Sign-up: 5 per hour per IP. Session refresh: 120 per 15 min per IP. Invites (create, accept, revoke): 10 per 15 min per IP and per account. Every request: 1200 per minute per IP. "IP" is the client address described under "Client addresses behind a proxy", and an IPv6 /64 counts as one. Realtime streams: 4 per user (`429`) and 64 in total (`503 server_busy`). `429` with `Retry-After`. In memory, so they reset when the server restarts. |
| Browser access | CORS allow-list of exact origins; no wildcard and no credentials mode (tokens travel in the `Authorization` header, never in cookies or URLs). Requests from other origins get `403`. |
| Headers | `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, and in production `Strict-Transport-Security: max-age=31536000` on every response. |
| Logs | One JSON line per request: method, route template (for example `/v1/events/:id`), status, duration. Never bodies, tokens, e-mail addresses, IP addresses, query strings or calendar content. |
| Realtime (SL-SEC-004) | Server-Sent Events carry only the change cursor (no calendar data); clients then pull. Each stream's queue holds at most one chunk. A change only marks the stream: one notification with the household's latest cursor is sent when the client can take it, at most every 250 ms, so any number of changes costs one small event. A client that cannot take data for 60 s is dropped and its connection cut. Streams end with an `auth` event on sign-out, expiry or removal from the household, and are closed after 1 h. Every ending (client gone, aborted request, sign-out, revocation, lifetime, slow client, shutdown) releases the stream's timers, change subscription and abort listener. |
| Files | Database and backups are created with mode `0600`. Binds to `127.0.0.1` unless `--host` says otherwise; see "Deployment modes". |

Known limits: one server process per database (rate limits, stream notifications and the hashing queue are in memory); no e-mail verification, password reset, password change or account deletion yet (owner decisions, see below); the proof replay cache is in memory too (a replay after a restart still meets a spent refresh token and yields nothing); a signed-out device's cache is wiped, but a device that is lost while signed in keeps its cache until its session reaches the idle or absolute limit, the person leaves from another device, or the partner removes them.

## HTTP API (v1)

Every response body is a contract `Result`: `{ "ok": true, "value": … }` or `{ "ok": false, "error": { "code", "message", "reason"?, "issues"?, "current"? } }`. Status: 400 invalid, 401 not signed in / wrong credentials, 403 not allowed, 404, 409 conflict (body has `current`), 413, 415, 429, 500.

| Method | Path | Body |
| --- | --- | --- |
| POST | `/v1/auth/sign-up` | `{ email, password, displayName, persist?, deviceKey? }` → `{ token, session, refresh?, serverTime }` |
| POST | `/v1/auth/sign-in` | `{ email, password, persist?, deviceKey? }` → `{ token, session, refresh?, serverTime }` (`deviceKey`: public P-256 JWK) |
| POST | `/v1/auth/refresh` | `{ refreshToken, proof }` → the same grant; no access token needed (SESSIONS.md) |
| POST | `/v1/auth/sign-out` | `{ refreshToken? }` (the access token, the refresh token, or both) |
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
| GET | `/v1/health` | no authentication; `{ status: 'ok', protocol: 1, contractVersion }` (clients warn when the major version differs) |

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
3. Sign-in lifetimes (ADR-020): access 15 min; "stay signed in" 14 days idle / 30 days absolute; otherwise 12 h / 24 h. See [docs/sync/SESSIONS.md](../../docs/sync/SESSIONS.md) section 1.
5. Deleted-event retention (ADR-021): 30 days by default (7-365).
4. Whether a removed partner's work-calendar history stays readable to the remaining partner (current behaviour).
