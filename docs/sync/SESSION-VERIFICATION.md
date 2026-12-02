# Persistent sign-in: end-to-end verification (sprint 4, priority 5)

**Owner:** Stream C (Sync). **Branch:** `feature/sync`. **Status:** all requirements have passing tests on the real HTTP server with SQLite. The PostgreSQL rules are tested where they apply. The remaining gaps are on platforms or in the UI, and are listed in section 4. The protocol itself is in [SESSIONS.md](SESSIONS.md).

**How the tests run:**
- The real client (`createRemoteConnection`) talks to the real server (`startSyncServer`: `node:http`, the request handler and `node:sqlite` on a temporary file) over HTTP on 127.0.0.1.
- Time is a manual clock shared by the server and the client, so 14-day and 30-day limits run in milliseconds.
- Storage doubles stand in for the platforms: an OS store keeps every key (Keychain, Keystore, `safeStorage`). A PWA store follows Stream E's documented rule: only `persist:` keys survive a reload.
- Synthetic data only.

```sh
node --import tsx --disable-warning=ExperimentalWarning --test backend/tests/server-session-verification.test.ts   # 14 tests, (a)-(f)
node --import tsx --disable-warning=ExperimentalWarning --test "backend/tests/server-*.test.ts" "packages/sync/tests/**/*.test.ts"
PATH=/usr/lib/postgresql/16/bin:$PATH npm run test:rls
```

## 1. Matrix

Abbreviations for the test files:
- **V**: `backend/tests/server-session-verification.test.ts`, new in this task. Every V test was mutation-checked (section 3).
- **S**: `backend/tests/server-sessions.test.ts` (raw HTTP).
- **C**: `packages/sync/tests/sessions-client.test.ts` (client over the in-process core).
- **N**: `backend/tests/server-namespace.test.ts`.
- **R**: `backend/tests/rls.test.ts` (PostgreSQL 16).
- **A**: `backend/tests/server-auth.test.ts`.
- **I**: `scripts/ci/integrated-e2e.mjs` (the lead's "Integrated app" CI job): the real PWA build, the real HTTPS server and two Chrome profiles. It is outside Stream C's paths; it is listed in section 1a because it proves the same requirements in a real browser.

| Req. | What must hold | HTTP + SQLite (real client) | PostgreSQL | Other streams | Status |
| --- | --- | --- | --- | --- | --- |
| **(a)** resume | With "stay signed in", a restart resumes and renews silently. Without it, a restart needs a sign-in. | V: "(a) 'stay signed in' survives a restart (OS store)…"; V: "(a) PWA, by Stream E's rule…"; V: "(a) over Stream E's real web store (@synclife/platform)…"; V: "(a) without 'stay signed in' a restart needs a new sign-in (OS store, PWA, memory-only store)…". Also C: "'stay signed in' survives a restart…" and "without durable storage, or without 'stay signed in'…" | Not applicable: no session logic in SQL | A: `apps/ui/tests/unit/signin.test.ts` "ADR-020: start-up resumes a kept session first" and "…sign-in sends persist only when the user asks and the platform can keep it". E: `packages/platform/tests/web-secure-storage.test.ts` "only 'persist:' keys reach the store…" and `web-secure-storage.browser.test.ts` "Chrome: persisted values survive a reload as ciphertext…" | **Verified**, also in a real browser (1a) |
| **(b)** per-server isolation | Server B never reads, sends or replaces server A's tokens or device-key binding. | V: "(b) server B never reads, sends or replaces server A's tokens or device-key binding". The test watches every key B touches in the shared storage and key store, checks every request B sends (headers and bodies), gives each server its own key and thumbprint, and checks A's record and key are unchanged after B's sign-in, renewal and sign-out, and that A still renews. Also N: "a second server never reads, sends or replaces the first server's token" | Not applicable | A: `apps/ui/tests/unit/switching.test.ts` "ISS-030: each household server keeps its own session token…" (Stream A fixed it on `feature/ui`, `c6b0f54`) | **Verified** |
| **(c)** revocation + wipe | Sign-out, leave, remove-partner and refresh reuse end the family, and the client wipes its stored credentials. | V: "(c) sign-out ends the family…"; "(c) leaving the household…"; "(c) a removed partner's device learns it, keeps the reason, and wipes…"; "(c) refresh-token reuse (a cloned device…)…". Each checks the database (`session_families.revoked_reason`), and that the session record (both keys), the device key and the cache are gone. Also S: "reuse of a spent refresh token…", "sign-out ends the family…", "leaving and removing a partner end the families…" | R: "a removed partner and a leaver lose access immediately; the remaining partner keeps it" (families revoked by `remove_partner()` and `leave_household()`). Sign-out and reuse are handled by the server only. | A: `signin.test.ts` "ISS-058: a session that ends in use says so on sign-in…" and "ISS-058: signing out on purpose is not reported as an ended session" | **Verified.** Fixed in this task (F2). UI gap G4 |
| **(d)** stolen refresh token | A refresh token without the device key gets nothing, and the attempt ends the family. | V: "(d) a refresh token stolen without the device key gets nothing, ends the family, and the device then signs out". The thief claims the victim's public key but signs with their own, and gets `device_key_mismatch` with no token in the body. A second try gets `session_expired`. The victim's device is signed out and wiped. The key cannot be exported (`jwk`, `pkcs8`). Also S: "a stolen refresh token is useless without the device key…" | Not applicable | E: `web-secure-storage.test.ts` "the AES key and the device private key cannot be exported" (for E's own key; see G2) | **Verified** |
| **(e)** expiry | Idle and absolute limits, for both kinds of session. | V: "(e) idle limit: unused for longer than 14 days, the server refuses even a valid proof…"; "(e) absolute limit: used every 10 days it renews, but never past 30 days…"; "(e) without 'stay signed in': renewable within the app run for at most 24 hours". Also S: "expiry: idle and absolute limits…"; C: "past the idle limit: resumeSession is null and the credentials are gone" | R: "session_families and refresh_tokens: …housekeeping" (`sl_maintenance()` removes expired families, and their tokens cascade) | none | **Verified** |
| **(f)** only hashes at rest | The server stores no plaintext token, refresh token, proof, invite code or password, in its files or its logs. | V: "(f) at rest the servers hold only hashes…". Every secret the earlier V tests produced (over 40, collected on the wire) is searched for in the database, WAL and SHM files of both servers, and in their logs. `sessions`, `refresh_tokens` and `invites` hold SHA-256 hex only. Also A: "only hashes are stored: scrypt password hashes…" and "logs carry route templates and statuses only…" | R: "session_families and refresh_tokens: …constraints…" (`token_hash` must be 64 hex characters); "pairing invites" (invites stored as `sha256`). PostgreSQL holds no access tokens: the JWTs are the auth provider's. | none | **Verified** |

## 1a. The same requirements in a real browser (the lead's integrated test, **I**)

| Req. | Check in `scripts/ci/integrated-e2e.mjs` |
| --- | --- |
| (a) | "Jamie ("Stay signed in") reloads and is still signed in, without typing anything"; "Sam (not "Stay signed in") reloads and has to sign in again; nothing of the session is persisted" |
| (b) | "Jamie connects the same device to a second household server: nothing server A issued is ever sent to server B" |
| (c) | "after Jamie signed out of server A, server A refuses Jamie's old access token"; "signing out of server B wipes everything this device stored for it" |
| (f), client side | "stored credentials are ciphertext under non-extractable keys; no token, password or email in clear" |

The lead reports 12/12 in CI run 46896040898. Stream C did not run it.

## 2. Fixes made during this verification

| # | Problem | Fix (commit) | Test that now catches it |
| --- | --- | --- | --- |
| F1 | "Stay signed in" would not survive a reload in the PWA. Stream E's web store keeps only `persist:` keys, and the client stored the session under `synclife.session.v1:<ns>`. The client still told the UI the session was persistent. | A persistent session is stored under `persist:synclife.session.v1:<ns>`, and a session of this run under the plain key, which stays in memory in the PWA (`8c47e75`). | V "(a) PWA…" (mutation M1) |
| F2 | After leaving the household, or after a `membership_revoked` answer, the stored session, refresh token and device key stayed on the device until the next renewal (up to 15 minutes, or longer when offline). | `leaveHousehold()` and any `membership_revoked` answer wipe them at once. `authProblem` keeps `membership_revoked` after the wipe (`8c47e75`). | V "(c) leaving…" (M6), "(c) a removed partner's device…" (M7, M7b) |
| F3 | `resumeSession` judged the access token by `Date.now()`, not by the connection's clock. That hid a missing start-up discard of a non-persistent session. | It now uses the injected clock and the server-time offset (`1d303f1`). | V "(a) without 'stay signed in'…" (M2) |

## 3. Mutation checks (each guard reverted, the tests run, the file restored)

| Id | Guard reverted | Failing test(s) |
| --- | --- | --- |
| M1 | The `persist:` key for persistent sessions | V (a) PWA; V (a) over E's real store; V (b) |
| M2 | The start-up discard of a non-persistent session | V (a) without "stay signed in" |
| M3 | "Stay signed in" honoured on a `memory` store | V (a) without "stay signed in" |
| M4 | The device key namespaced per server | V (b), plus 6 others |
| M4b | The session key namespaced per server | V (b), plus 7 others |
| M5 | The sign-out wipe | V (c) sign-out |
| M6 | The leave wipe | V (c) leaving |
| M7 | The wipe on `membership_revoked` | V (c) removed partner |
| M7b | `authProblem` kept after the wipe | V (c) removed partner |
| M8 | Revocation on refresh-token reuse (server) | V (c) reuse |
| M9 | Revocation on a bad proof (server) | V (d) |
| M10 | The idle limit on refresh (server) | V (e) idle |
| M11 | The absolute cap and check (server) | V (e) absolute |
| M12 | The 24 h limit for a session that is not persistent | V (e) without "stay signed in" |
| M13 | Tokens stored unhashed | All 13 V tests fail: the database's 64-character CHECK refuses the rows |
| M13b | Tokens stored unhashed, with the CHECKs removed | V (f) only (found in the database files) |
| M14 | Request log carries the `Authorization` header | V (f) |
| P1 | PostgreSQL: `leave_household()` revokes families | R "a removed partner and a leaver…" |
| P2 | PostgreSQL: `refresh_tokens.token_hash` shape check | R "session_families and refresh_tokens…" |
| P3 | PostgreSQL: session tables closed to clients (grant instead of revoke) | R "session_families and refresh_tokens…" |

## 4. Gaps (outside Stream C's paths, or needing a device)

| # | Gap | Who | Suggested test |
| --- | --- | --- | --- |
| G1 | **Closed.** V "(a) over Stream E's real web store…" runs the real client over E's `createWebSecureStorage` in Node (E's logic, Node WebCrypto, E's memory `SecureKv` as the disk): one ciphertext record, resume after a reload, nothing left after sign-out. IndexedDB itself and the browser's key handling are covered by the integrated test (1a) and by E's `web-secure-storage.browser.test.ts`. | — | — |
| G2 | There are two non-extractable device keys (ISS-065). The sync client keeps its own per-server key in IndexedDB `synclife-keys-<ns>`. E's `PlatformServices.deviceKey` is not used. Not a vulnerability. Sign-out deletes the sync client's key; E's `clear()` deletes E's. | Lead, C and E (v0.4 signer interface) | — |
| G3 | **Native shells: no test proves the device key survives an app restart in a real WKWebView or Android WebView.** The client keeps it in the WebView's IndexedDB, and the refresh token is in the Keychain or Keystore. If the WebView drops IndexedDB, "stay signed in" ends (fail-safe: sign in again). | E (device test), or the owner during the beta | On a phone: sign in with "Stay signed in", force-quit, reopen after 20 minutes. The app must open signed in. |
| G4 | The UI has no leave or remove-partner action for a household server (only the demo connection implements them). The client-side wipe is tested here, but not the screen that follows. | A | A unit test: after `leaveHousehold()`, the app shows sign-in |
| G5 | Real browsers: only Chromium is automated (ISS-061). Safari's 7-day cap on script-writable storage in a tab ends "stay signed in" safely (ISS-068). | A and the lead (WebKit CI) | Safari smoke test of resume after a reload |
| G6 | The proof replay cache is in memory per process. A restart clears it, but a replayed request then meets a spent refresh token and gets nothing (SESSIONS.md §9). | — (documented) | — |
| G7 | PostgreSQL has no sign-out, reuse or expiry logic, by design. With Supabase Auth, its own rotation applies and the new session tables stay empty. | Owner (hosting decision) | — |
