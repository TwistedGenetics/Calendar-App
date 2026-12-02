# Persistent sign-in: session protocol (ADR-020)

**Owner:** Stream C (Sync). **Status:** implemented on `feature/sync` for review by ChatGPT. The lifetimes are an **owner decision**. Nothing is deployed, and no external service is used. Synthetic data only.

Code: `packages/sync/src/core/sessions.ts` holds the policy, proofs and replay cache, shared by server and client. `packages/sync/src/core/core.ts` has the server rules: `grantSession`, `refreshSession`, `signOut` and the revocations. `packages/sync/src/client/session-manager.ts` is the client side, and `packages/sync/src/client/connection.ts` wires it in. Storage: `backend/server/sqlite-store.ts` (schema v2) and `backend/migrations/0003_contract_v03.sql` (PostgreSQL).

## 1. Decisions for the owner: lifetimes and defaults

All values are server-configurable (`ServerConfig.sessions`, or `MemoryBackendOptions.sessions`) within the bounds below. A configuration outside the bounds stops the server at start-up. An idle limit may not exceed its absolute limit.

| Setting | Default | Bounds | What it means |
| --- | --- | --- | --- |
| `accessTtlMinutes` | **15 min** | 1-60 | Lifetime of a bearer access token. It is renewed silently about a minute before expiry. |
| `persistentIdleDays` | **14 days** | 1-90 | "Stay signed in": the device must be used at least this often. Each refresh extends it, never past the absolute limit. |
| `persistentAbsoluteDays` | **30 days** | 1-365 | "Stay signed in": after this time the password is needed again, however often the device is used. |
| `sessionIdleHours` | **12 h** | 1-48 | Without "stay signed in": the idle limit within one app run. |
| `sessionAbsoluteHours` | **24 h** | 1-168 | Without "stay signed in": the absolute limit. A restart always needs a new sign-in (the refresh token and key are in memory only). |
| `refreshGraceSeconds` | 30 s | 0-120 | A spent refresh token, presented again with a valid proof within this window, is treated as a race between two tabs, not as theft. |
| `proofMaxAgeSeconds` | 120 s | 30-600 | Clock-skew window for a proof's `iat` (past). |
| `proofMaxFutureSeconds` | 60 s | 0-300 | Clock-skew window for a proof's `iat` (future). |
| `refreshPerIp` (rate limit) | 120 per 15 min | server config | Refresh requests per client address. |

**Why these defaults:**
- 15-minute access tokens bound what a leaked bearer token is worth.
- 30 days absolute and 14 days idle mean a phone used daily asks for the password about once a month. A phone left unused for two weeks asks sooner. These are conservative for a calendar that holds a household's schedule.
- Without "stay signed in", 12 h idle and 24 h absolute cover a working day.

**Owner choices to make:**
1. Confirm or change the five lifetimes.
2. Accept that a Safari *tab* (not an installed home-screen app) may lose a persistent sign-in after 7 days without use (section 6).
3. Accept that without WebCrypto (only an insecure `http://` origin), sign-in is access-only: 15 minutes, no renewal.

The old default access lifetime (sprint 3: 30 days, `sessionTtlMinutes`) is now only a test and demo override (`sessionTtlMinutes`, unbounded). It is not for production.

## 2. Recommendation: key-bound refresh (DPoP-style), not a cookie

ADR-020 allows two ways to keep the refresh credential from page script:
- **(a)** a refresh token sender-constrained to a non-extractable WebCrypto key, with a signed proof per refresh;
- **(b)** an `HttpOnly; Secure; SameSite=Strict` cookie when the PWA and server share a site.

**I recommend (a), and implemented (a).**

- **Cross-site is the normal case for us, so the cookie would often be third-party.**
  - The Capacitor iOS and Android shells load from `capacitor://localhost` or `https://localhost`.
  - Electron loads from a file or custom scheme.
  - A self-hosted server is often on a different site from wherever the PWA is served, for example a home server name.
  - In all of these, a cookie set by the sync server is a third-party cookie.
  - Safari and WKWebView block third-party cookies outright (WebKit "full third-party cookie blocking", Safari 13.1, 2020: <https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/>). Other browsers are restricting them too.
  - `SameSite=Strict` would also withhold the cookie on cross-site requests, by design.
  - Option (b) would therefore work only for a same-site PWA deployment, and we would still need (a) for every other client.
- **One mechanism for every platform.** The same proof works in browsers, WebViews, Electron and Node: WebCrypto ECDSA P-256 is everywhere we run. On native, Stream E can later back the key with the Secure Enclave or StrongBox (section 9).
- **No CSRF surface.** No ambient credential is sent automatically, so the refresh endpoint needs no CSRF token or `Origin` checks.
- **Same XSS exposure as a cookie, and no worse.** In both designs, script running in the page can use the credential while the page is open, and neither lets it take the credential away. With (a), the private key cannot be exported, and a refresh token copied out of storage is useless without it.

**What (a) costs:**
- a signature per refresh (every ~15 minutes);
- an IndexedDB entry for the key;
- the clock-skew handling in section 5.

## 3. Protocol

### Tokens
- **Access token** `slt_` + 43 base64url characters (256 random bits). It is a bearer token on every API call (`Authorization: Bearer`). The server stores only SHA-256 of it (`sessions.token_hash`). Expiry is `min(now + accessTtl, family absolute expiry)`.
- **Refresh token** `slr_` + 43 base64url characters (256 random bits). It is single-use. The server stores only SHA-256 (hex) of it, with a generation number (`refresh_tokens`).
- **Device key**: ECDSA P-256, generated on the device for each sign-in, private half **non-extractable**. Only the public JWK `{kty:'EC', crv:'P-256', x, y}` is sent. A JWK with a private `d` member, or any other key type, is refused. The server stores only its RFC 7638 thumbprint.
- **Session family**: one per sign-in on one device. It holds the user, the key thumbprint, `persistent`, the idle and absolute expiry, `last_used_at`, and revocation (time and reason). Every access and refresh token issued from that sign-in belongs to it.

### Sign-in and sign-up
Request: `POST /v1/auth/sign-in` with `{ email, password, persist?, deviceKey? }`. `sign-up` takes the same fields plus `displayName`.

Grant:

```json
{
  "token": "slt_…",
  "session": { "userId": "…", "expiresAt": "…", "persistent": true, "renewableUntil": "…" },
  "refresh": { "token": "slr_…", "renewableUntil": "…", "persistent": true },
  "serverTime": "2026-12-02T10:00:00.000Z"
}
```

- With `deviceKey`, a family is created. `persistent` uses the persistent limits, otherwise the session limits. `renewableUntil = min(idle expiry, absolute expiry)`.
- Without `deviceKey`, the grant is access-only: no family and no `refresh`. `persistent` is false and the session ends with the access token. Clients send a key whenever WebCrypto is available.
- The client sends `persist: true` only when it can keep the session: `SecureStorage.protection` is not `memory` **and** its `DeviceKeyStore` is durable.

### Refresh
Request: `POST /v1/auth/refresh` with `{ refreshToken, proof }`. It needs no access token.

The proof is a compact JWS signed with the device key:
- header: `{ "typ": "synclife-refresh+jwt", "alg": "ES256", "jwk": <public JWK> }`;
- claims: `{ "jti": <random, 16-128 chars>, "iat": <seconds, server clock>, "htm": "POST", "htu": <refresh URL>, "rth": base64url(SHA-256(refreshToken)) }`.

The server checks, in this order:
1. The body shape and the token format. Then: is the token known, is its family live, and is it within its idle and absolute limits? If not: `session_expired`. A family revoked with `membership_revoked` answers `membership_revoked`.
2. The proof:
   - it is well formed;
   - its `jwk` thumbprint equals the family's;
   - the ES256 signature verifies;
   - `htm` is POST;
   - the `htu` path ends with `/v1/auth/refresh`;
   - `rth` matches the presented token.

   Any failure **revokes the family** (`device_key_mismatch`). A refresh token without its device key is treated as stolen.
3. The proof time: `iat` must be within `[now - proofMaxAge, now + proofMaxFuture]`. Otherwise the answer is `proof_stale` with `current: { serverTime }`. The family is **not** revoked, because this is clock skew, not theft.
4. Replay: a `(thumbprint, jti)` pair already seen inside the proof window is answered with `proof_replayed`.
5. In one transaction:
   - If the token is already spent and was spent at most `refreshGraceSeconds` ago, the answer is `refresh_rotated` (409). The family lives, and the caller re-reads storage, where the winner saved the new tokens.
   - If it was spent longer ago, this is **reuse**: the family is revoked (`refresh_reuse`), together with its access tokens, and the answer is `session_expired`.
   - Otherwise the token is marked spent and the next one (generation + 1) is issued. `idle expiry` becomes `min(now + idle, absolute)`; the absolute expiry never moves. A new access token is issued and the same grant shape is returned with `serverTime`.

### Sign-out
`POST /v1/auth/sign-out` with the bearer access token, and optionally `{ refreshToken }`.
- It revokes the whole family (`signed_out`): every access and refresh token of that sign-in.
- The refresh token alone is enough, so a device whose access token has expired can still sign out.
- Other devices are not affected.

The client then deletes the stored session, the refresh token and the device key, and wipes the local cache.

### Resume at start-up (`AuthAdapter.resumeSession()`)

| Stored state | Result |
| --- | --- |
| Nothing stored | `null`. |
| The access token is still good | The session, without contacting the server. |
| No longer renewable (past `renewableUntil`, or not persistent) | Credentials deleted; `null`. |
| Offline | `offline` with reason `device_offline`. The saved sign-in is **kept**. |
| Renewable and online | One refresh, then the session; `null` if the server ended it. Network and server errors are returned as errors, and the saved sign-in is kept. |

A stored session that is not persistent belongs to an earlier app run. It is discarded when the connection is created.

## 4. Error reasons

| `reason` | `code` | HTTP | When | Client does |
| --- | --- | --- | --- | --- |
| `session_expired` | `unauthorized` | 401 | Family revoked, expired, or a spent token reused | Deletes credentials; shows sign-in |
| `device_key_mismatch` | `unauthorized` | 401 | Proof missing, forged, signed by another key, or bound to another request or token. The family is revoked. | Deletes credentials; shows sign-in |
| `proof_stale` | `unauthorized` | 401 | `iat` outside the window; `current.serverTime` is given | Corrects its clock offset and retries **once** |
| `proof_replayed` | `unauthorized` | 401 | Same proof ID seen before. A client never repeats a `jti`, so someone else sent this request first. | Ends the local session (fail-safe); shows sign-in |
| `refresh_rotated` | `conflict` | 409 | Another tab or process just renewed with this token | Re-reads storage and uses the winner's tokens |
| `membership_revoked` | `unauthorized` | 403 | The family was ended by leave or remove partner | Wipes the cache and the stored credentials (session, refresh token, device key); shows the "removed" state |
| `rate_limited` | `unknown` | 429 | Over `refreshPerIp` | Backs off; keeps the session |

`session_expired`, `device_key_mismatch`, `membership_revoked` and `rate_limited` are already in `KnownErrorReason` (v0.3). `proof_stale`, `proof_replayed` and `refresh_rotated` are proposed in `docs/contract-proposals/sync-005-reasons-v03-followup.md`. The client handles them inside the session manager, so the UI never sees them.

## 5. Client behaviour

- **Single flight.** One renewal at a time per connection. Across tabs, `navigator.locks` (Web Locks) serialises renewals under the lock `synclife-renew:<session key>`. After the lock is taken, storage is re-read: if another tab has already renewed, nothing is sent.
- **Two tabs without Web Locks.** One wins. The other gets `refresh_rotated` and re-reads storage. The family survives (test: "two tabs renewing at once").
- **Clock skew.** Each grant carries `serverTime`, and the client stores `clockOffsetMs = serverTime - deviceTime`. Proofs use `deviceTime + offset`. On `proof_stale`, the client takes the returned `serverTime`, corrects the offset and retries once. A device clock hours off still renews (test: "clock skew").
- **Automatic renewal.** Before each API call, the access token is renewed if it expires within about a minute (`renewBeforeMs`, default 60 s). A call refused with `invalid_token` triggers one renewal and one retry. The SSE stream always opens with a fresh token. The server closes a stream quietly just before its token expires, and the client reconnects with a new one.
- **Offline.** No renewal is attempted while the device reports itself offline. The saved sign-in and the queue are kept.
- **Without WebCrypto** (`crypto.subtle` is missing, which happens only on an insecure origin), sign-in is access-only and lasts the access lifetime.

## 6. Where credentials live, per platform

| Platform | Access token, session facts, refresh token (persistent only) | Device private key | Stay signed in offered? |
| --- | --- | --- | --- |
| PWA, installed or in a tab | `SecureStorage` with `protection: 'non-extractable-key'` (values wrapped by a non-extractable WebCrypto key; Stream A/E) | IndexedDB `synclife-keys-<ns>`, `CryptoKey` stored by structured clone: script can use it but not read it | Yes |
| iOS / Android (Capacitor) | `SecureStorage` on Keychain / Keystore (`'os'` or `'hardware'`; Stream E) | IndexedDB in the WebView (as the PWA) | Yes |
| Desktop (Electron) | `SecureStorage` on `safeStorage` (`'os'`; Stream E) | IndexedDB in the renderer | Yes |
| Any platform with `protection: 'memory'` or no durable key store | Memory only | Memory only | **No**. Sign-in lasts the app run |

- Keys and storage are namespaced per server (ui-008): `synclife.session.v1:<ns>` and `synclife.device-key.v1:<ns>`, where `<ns>` is a 32-hex hash of the normalised server URL.
- A persistent session is stored under **`persist:synclife.session.v1:<ns>`**. That is the key Stream E's PWA store keeps across a reload, as AES-GCM ciphertext. Every other key, including a session of this app run under the plain key, stays in memory in the PWA. Native stores keep both.
- The refresh token of a session that is not persistent is never written to storage.
- The local event cache (IndexedDB `synclife-sync-<ns>`) never holds a token. A test checks this.
- **Safari note.** Safari limits script-writable storage, including IndexedDB, for a site in a browser tab: it is cleared after 7 days without user interaction. Home-screen web apps are exempt (same WebKit post). In a Safari tab, an unused "stay signed in" session can therefore end after 7 days rather than 14. This fails safe: the user signs in again.

## 7. Revocation

| Event | Effect |
| --- | --- |
| Sign-out | The device's family is revoked (`signed_out`): all its access and refresh tokens. |
| Leave household | All the leaver's families are revoked (`membership_revoked`). The leaver's device wipes its stored credentials at once. |
| Remove partner | All the partner's families are revoked (`membership_revoked`). The partner's device wipes its stored credentials at its next request, or as soon as its realtime stream reports the change. |
| Refresh-token reuse, or a refresh without a valid proof | That family is revoked (`refresh_reuse` / `device_key_mismatch`), including its access tokens. |
| Expiry | Idle or absolute expiry stops refresh. Housekeeping (`maintenance()`, also run at server start; `sl_maintenance()` on PostgreSQL) removes families expired or revoked more than a day ago, and their refresh tokens cascade. |

**Access tokens and `membership_revoked`.** When a membership ends, the family's access tokens are deliberately left valid until they expire. The person's next request then reports `membership_revoked` (403), not a generic "sign in again", so their client wipes its cache and shows the right screen. Data access stops at once anyway, because every request re-checks membership. On PostgreSQL, RLS uses `revoked_at` in the same way.

## 8. Threat model

| Threat | Outcome |
| --- | --- |
| Access token leaked (log, crash report, storage dump) | Usable for at most 15 minutes. Sign-out ends it sooner. |
| Refresh token copied from storage, backup or a synced profile, without the key | Useless: every refresh needs a proof from the non-extractable key. Presenting it revokes the family, which fails safe: the owner signs in again. |
| Refresh request captured (for example at a TLS-terminating proxy) and replayed | Blocked by the `jti` cache within the window. After the window, the proof is stale. Either way the refresh token is spent, and a later replay counts as reuse and revokes the family. A replay never yields tokens. |
| Token stolen, and the thief refreshes first | When the real device refreshes, it presents a spent token. If that is outside the grace window, the family is revoked and both lose access. The owner signs in again, and the thief's tokens are dead. |
| Script injection (XSS) in the live app | It can make requests, and sign proofs, while the page is open, exactly as it could with a cookie. It cannot export the key. Mitigations: the CSP of the PWA (Stream E), short access lifetime, sign-out. |
| Server database leaked | Only SHA-256 hashes of access and refresh tokens, plus public key thumbprints. Nothing in it can be used to sign in. Passwords are already hashed separately (scrypt or PBKDF2). |
| Device lost while signed in persistently | The partner can remove them, or they can leave from another device, which revokes all their families. Otherwise the session ends at the idle or absolute limit. A remote "sign out other devices" list is deferred (ADR-020: only if it fits the approved design). |
| Clock wrong on the device | Handled by the server-time offset and one corrected retry. The family is never revoked for skew. |

## 9. Limitations and follow-ups

1. **`htu` is checked by path only.** Behind a reverse proxy, the server cannot know its public origin. The binding to the refresh token (`rth`) and to the method still holds, so a proof cannot be reused for another token or endpoint.
2. **The `jti` replay cache is in memory and per process.** The self-hosted server is a single process. After a restart the cache is empty, but a replayed request still meets a spent refresh token (see the threat model), so it yields nothing. A multi-process deployment would need a shared cache. PostgreSQL would be the natural place for it, but there is no table for it yet.
3. **Hardware-backed keys on native platforms.** `DeviceKeyStore` holds WebCrypto `CryptoKeyPair`s. Using a Secure Enclave or StrongBox key needs a small signer interface (`publicJwk()`, `sign(bytes)`) from Stream E. The protocol does not change.
4. **The active-devices list is not built.** The data exists (families with `created_at` and `last_used_at`). Showing it is a UI decision.
5. **A refresh response lost in transit ends the session.** The server marked the old token spent, but the client never received the new one. Its next attempt within the grace window gets `refresh_rotated` with nothing new in storage, which counts as a transient failure. After the window, the attempt counts as reuse and the family ends, so the user signs in again. This fails safe. Returning the same new tokens again during the grace window would require storing them in plaintext, which I avoided. The transport never retries a request by itself.
6. **Supabase option.** If the owner chooses Supabase Auth instead of this server, Supabase's own refresh rotation and reuse detection apply. The PostgreSQL tables `session_families` and `refresh_tokens` (0003) are then unused. The revocation on leave and remove still works through `household_members.revoked_at` and RLS.

## 10. Tests (all executed; see the hand-back for counts)

End-to-end matrix of requirements (a)-(f) against the real HTTP server: [SESSION-VERIFICATION.md](SESSION-VERIFICATION.md).


**Server** (`backend/tests/server-sessions.test.ts`, over HTTP with SQLite):
- grant shape and lifetimes;
- rotation;
- proof replay;
- reuse ends the family;
- stolen refresh token without the key;
- two-tab rotation race;
- clock skew;
- idle and absolute expiry;
- sign-out with only the refresh token;
- leave and remove partner;
- rate limit;
- policy bounds.

**Client** (`packages/sync/tests/sessions-client.test.ts`):
- restart with "stay signed in";
- no persistence without durable storage or without opt-in;
- non-extractable per-sign-in key;
- automatic renewal, with no token in the cache;
- two tabs;
- clock skew;
- offline resume;
- idle expiry;
- sign-out wipes everything;
- `membership_revoked` during renewal.

**PostgreSQL** (`backend/tests/rls.test.ts`):
- the session tables have RLS and no client access;
- constraints;
- cascade;
- housekeeping;
- leave and remove revoke families.

Run them:

```sh
node --import tsx --test backend/tests/server-sessions.test.ts packages/sync/tests/sessions-client.test.ts
PATH=/usr/lib/postgresql/16/bin:$PATH npm run test:rls
```
