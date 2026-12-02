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
| `main.ts` | Command line: `serve` (default) and `backup`. |
| `app.ts` | Puts the store, core, password hasher, handler and HTTP server together. |
| `handler.ts` | Web-standard `(Request, { ip }) => Response`: routing, strict JSON, body limits, CORS, security headers, rate limits, Server-Sent Events. No Node APIs except hashing, so it can move to a Workers-style runtime. |
| `node-adapter.ts` | Connects the handler to `node:http` (streams request and response bodies). |
| `sqlite-store.ts` | The `SyncStore` on SQLite: schema, migrations (`PRAGMA user_version`), `VACUUM INTO` backups. |
| `scrypt.ts` | Password hashing (scrypt). |
| `rate-limit.ts` | In-memory fixed-window rate limits. |

The HTTP protocol (routes, bodies, status codes) is defined once in `packages/sync/src/http/protocol.ts` and used by both the server and the client.

## Running it on a Mac (both phones on the home Wi-Fi)

Needs Node 22 (the repository's version). From the repository root:

```sh
# This Mac only (default: 127.0.0.1), database file created with owner-only permissions
node --import tsx --disable-warning=ExperimentalWarning backend/server/main.ts --port 8787 --db ~/SyncLife/synclife.db

# Reachable from other devices on the home network (read "Security" first)
node --import tsx --disable-warning=ExperimentalWarning backend/server/main.ts --host 0.0.0.0 --port 8787 \
  --db ~/SyncLife/synclife.db --allow-origin http://localhost:5173
```

- `--allow-origin` lists the exact web origins allowed to call the server from a browser (the dev UI, the PWA's address, `capacitor://localhost` for iOS, `https://localhost` for Android). Never `*` or `null`. Native requests without an `Origin` header are always allowed.
- In the app, point `createRemoteConnection({ baseUrl })` at `http://<mac-name>.local:8787` (plain `http://` is accepted only for this machine, private network addresses and `*.local`) or, better, at the HTTPS address of the TLS proxy below.
- macOS asks once whether Node may accept incoming connections; allow it only for the home network. To keep it running, a `launchd` agent is the usual choice (not provided: owner decision).
- `node:sqlite` prints an "experimental" warning on Node 22; `--disable-warning=ExperimentalWarning` hides it.

### Put it behind HTTPS before real use

The server speaks plain HTTP. Anyone on the same Wi-Fi could read session tokens and calendar data in transit, so for real use terminate TLS in front of it and bind the server to `127.0.0.1`:

- **Caddy** (`reverse_proxy 127.0.0.1:8787`) with its automatic local certificate authority, or a real certificate for a domain you own; or
- **Tailscale** (`tailscale serve`) so only your own devices can reach it, with HTTPS certificates for the tailnet name.

Both are widely used for exactly this; check their current terms and costs. They are third-party software (and, for Tailscale, an account): **owner approval needed**. Behind a proxy, add `--trust-proxy` (so rate limits see the real client address from `X-Forwarded-For`) and `--hsts`.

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
| Accounts | E-mail + password. Passwords: at least `PASSWORD_MIN_LENGTH` (12) characters, at most 256, NFC-normalised, hashed with **scrypt N=2^17, r=8, p=1** (128 MiB, about 0.3 s per hash on the development machine), 16-byte random salt per password, parameters stored with the hash and upgraded at the next sign-in. |
| Sessions | Opaque 256-bit random tokens (`slt_…`); only their SHA-256 is stored. 30-day absolute expiry, revocation on sign-out. Identity and household membership are derived from the token on every request; requests never carry a user ID or role. |
| Generic errors | Wrong password and unknown e-mail give the same `401 invalid_credentials` after the same amount of hashing work. A taken e-mail at sign-up gives a generic refusal (sign-up cannot be fully enumeration-proof without e-mail verification; it is rate limited). |
| Invites | 100 random bits, shown once, stored as SHA-256; single use, 24 h default (5 min to 7 days), one live invite per household; a paired household never takes a third member. |
| Authorisation | `AUTHZ_MATRIX`: both partners read all three calendars; only the owner writes a work calendar; both write Family; outsiders nothing. Optimistic concurrency on every write (no silent last-write-wins), idempotent operation IDs, atomic batches, tombstones instead of deletes, explicit restore. |
| Input | Strict JSON objects only (`Content-Type: application/json`), unknown keys refused at every level, contract validators for every payload, per-route body limits (1 KiB to 16 MiB; 413 beyond), malformed JSON or UTF-8 refused. |
| SQL | Every statement is prepared with `?` parameters; no SQL is built from values. `STRICT` tables, foreign keys, CHECK constraints, a two-member trigger, one-active-membership and one-family-calendar unique indexes. `secure_delete` overwrites deleted content. |
| Rate limits | Sign-in: 20 per 15 min per IP and 5 failures per 15 min per account (then even the right password waits). Sign-up: 5 per hour per IP. Invites (create, accept, revoke): 10 per 15 min per IP and per account. Every request: 1200 per minute per IP. Realtime streams: 4 per user. `429` with `Retry-After`. In memory, so they reset when the server restarts. |
| Browser access | CORS allow-list of exact origins; no wildcard and no credentials mode (tokens travel in the `Authorization` header, never in cookies or URLs). Requests from other origins get `403`. |
| Headers | `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, HSTS with `--hsts`. |
| Logs | One JSON line per request: method, route template (for example `/v1/events/:id`), status, duration. Never bodies, tokens, e-mail addresses, IP addresses, query strings or calendar content. |
| Realtime | Server-Sent Events carry only the change cursor (no calendar data); clients then pull. The stream ends with an `auth` event on sign-out, expiry or removal from the household. |
| Files | Database and backups are created with mode `0600`. Binds to `127.0.0.1` unless `--host` says otherwise and warns when it does. |

Known limits: one server process per database (rate limits and stream notifications are in memory); no e-mail verification, password reset, password change or account deletion yet (owner decisions, see below); tokens are not rotated during their 30 days; a signed-out device's cache is wiped, but a device that is lost while signed in keeps its cache until the token expires or the partner is removed.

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

## Hosting options (for the owner to decide; nothing is set up)

| Option | What changes in the code | Cost and approval |
| --- | --- | --- |
| **Self-host on the Mac** (this server) | Nothing. Add TLS (Caddy or Tailscale) for real use. | No fees. Needs: the Mac to be on when either phone syncs (offline edits queue until it is), the TLS tool (owner approval), and someone to keep backups. Away from home, sync needs Tailscale or port forwarding (not recommended). |
| **Cloudflare Workers + Durable Objects (SQLite)** | `handler.ts` already speaks `Request`/`Response`. The store becomes Durable Object SQL storage (synchronous SQLite, the same model as `sqlite-store.ts`), one object per household; realtime via the object. | Workers Free: 100,000 requests a day and **10 ms CPU per request**, which is too little for scrypt at the tuned cost, so sign-in would need the paid plan or a different password scheme (decision needed). Durable Objects with SQLite are available on the Free plan (5 GB stored, 5 million rows read and 100,000 written a day). Needs a Cloudflare account (owner approval). |
| **Cloudflare Workers + D1** | D1 is asynchronous and has no interactive transactions: run the core on a snapshot of one household's rows and commit the staged rows in one D1 batch guarded by the household sequence (compare-and-swap). Workers cannot hold SSE streams cheaply without Durable Objects, so realtime would be polling. | D1 Free: 5 GB, 5 million rows read and 100,000 written a day; same Workers CPU limit as above. |
| **Supabase (Postgres)** | Use `backend/migrations` (RLS policies, tested with the throwaway-cluster suite) with Supabase Auth and Realtime; a client transport for PostgREST RPCs would be needed. | Free plan: 0.5 GB database per project; free projects are paused after a week of low activity. Paid plans cost money (owner approval). Data is held by a third party. |

Figures were taken from the providers' pages on 2 December 2026 and change often; check them before deciding: [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/index.md), [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing), [Supabase free-project pausing](https://supabase.com/kb/faqs/platform/free-project-pausing), [Supabase free database size](https://supabase.com/changelog/33121-relaxing-database-size-limit-on-free-plan-0-5-gb-database-size-per-project).

## Owner decisions needed

1. Hosting: self-host on the Mac (with Caddy or Tailscale for HTTPS) or a provider above.
2. Account lifecycle: password reset (needs e-mail sending: a provider and approval), password change, account deletion and data retention.
3. Session lifetime (30 days now) and whether to add refresh tokens.
4. Whether a removed partner's work-calendar history stays readable to the remaining partner (current behaviour).
