# Zero-cost household server hosting: comparison (ISS-044)

**Stream C (Sync), sprint 3.** For the product owner to decide. **Nothing has been signed up for, deployed or provisioned.** Every option below needs owner approval: an account with a third party, a payment card on file, or hardware.

**Terms checked on 2 December 2026** on the providers' own pages (links in each section). Free tiers change often, so check them again before deciding. Where a page did not say something, this document says "not stated" rather than guessing.

The owner's Mac is **not** assumed to be always on.

## What the server needs

The self-hosted server is `backend/server` (README there). It has no third-party runtime code.

| Need | Detail |
| --- | --- |
| Runtime | **Node 22**, version **22.13 or later**. `node:sqlite` was added in 22.5.0 and needs no `--experimental-sqlite` flag from 22.13.0. It is still marked experimental (stability 1.1), so run with `--disable-warning=ExperimentalWarning`. ([Node 22 sqlite docs](https://r2.nodejs.org/dist/v22.23.2/docs/api/sqlite.json)). This repository and CI use Node 22.23.5. |
| Disk | A persistent, writable local disk for one SQLite file (WAL mode) and its backups. Tens of MB for a household. An ephemeral filesystem loses the data. |
| Process | One long-lived process per database. Realtime is Server-Sent Events (one open HTTP response per signed-in device). Rate limits and stream state are in memory. Platforms that scale to zero, or cut long responses, lose realtime: clients fall back to syncing on their next request. |
| Memory | Each sign-in hashes with scrypt (N=2^17, r=8): **128 MiB per hash**. The server runs at most 2 hashes at once (SL-SEC-003), so plan for about **512 MB** of RAM. That figure is an estimate (256 MiB for hashing plus Node itself) and has not been measured on any host. |
| CPU | About 0.3 s of CPU per sign-in on the development machine. Other requests are light. |
| HTTPS | Production mode refuses plain HTTP (SL-SEC-001). The server can terminate TLS itself (`--tls-cert`/`--tls-key`), or run behind a TLS proxy that sends `X-Forwarded-Proto: https`, with that proxy's address passed as `--trusted-proxy`. |
| Backups | `main.ts backup` (a consistent `VACUUM INTO` copy, mode 0600) plus per-household JSON export. These copies must be kept somewhere other than the server. |

## Summary

| Option | Recurring cost | Persistence | Sleeps or pauses | Card needed | UK data residency | Fits the server as it is? |
| --- | --- | --- | --- | --- | --- | --- |
| **A. Always-on device at home** | None (electricity) | Local disk | No (if configured) | No | **Yes** (at home) | **Yes.** No code change |
| **B. Oracle Cloud Always Free (Ampere A1)** | None within Always Free | 200 GB block storage, 5 backups | Idle instances "may be reclaimed" | **Yes** (verification) | **Yes**, with London (`uk-london-1`) as home region | **Yes.** No code change |
| C. Fly.io Free plan | $5 of usage a month included | Volumes ($0.15/GB-month) | Only if auto-stop is on | **Yes** | London region listed | Yes. Machine size must be checked against the $5 |
| D. Google Cloud e2-micro | None within Free Tier | 30 GB-months standard disk | No | Billing account required | **No** (US regions only) | Yes, technically |
| E. Cloudflare Workers + Durable Objects (Free) | None within limits | Durable Object SQLite, 5 GB | Objects hibernate | Not checked | **No UK-only option** (EU jurisdiction) | **No.** 10 ms CPU limit; rewrite needed |
| F. Supabase Free | None within limits | Postgres 500 MB, **no backups** | **Paused after 1 week of low activity** | Not stated | Not confirmed | **No.** Different auth and transport |
| G. Render Free | None | **Ephemeral filesystem** (data lost) | Spins down after 15 min | Not required to start | Not confirmed | **No** |
| H. Deno Deploy Free | None | No filesystem | Scales to zero | Not stated | Not stated | **No.** Being sunset in April 2027 |

**Recommendation (owner decision): A. An always-on device at home, with Tailscale for HTTPS and for access away from home.** B (Oracle Cloud Always Free in London) is the fallback if the owner would rather not run hardware at home, and accepts a card on file and the reclamation risk. Reasons and conditions are at the end.

## A. Always-on device at home (Raspberry Pi or a spare computer)

- **Cost:** a one-off hardware cost and electricity (electricity not estimated here). A Raspberry Pi 5 4 GB was listed at $70 in December 2025 ([Raspberry Pi, 1 Dec 2025](https://www.raspberrypi.com/news/1gb-raspberry-pi-5-now-available-at-45-and-memory-driven-price-rises/)), and Raspberry Pi announced a further $15 rise for 4 GB models on 2 February 2026 ([Raspberry Pi](https://www.raspberrypi.com/news/more-memory-driven-price-rises/)). A UK distributor listed the board at **£121.34 including VAT** on 2 December 2026 ([RS Components](https://uk.rs-online.com/web/p/raspberry-pi/0219253)). A power supply, case and storage (preferably an SSD rather than a microSD card) are extra and not priced here. A spare laptop or mini PC that is already owned costs nothing extra.
- **Persistence:** local disk. Backups: run `main.ts backup` on a schedule and copy the file off the device, for example to an encrypted external drive or encrypted cloud storage (the owner chooses).
- **Sleep:** none if the device is set never to sleep. Home power or internet outages are covered by the apps' offline queue: edits wait and replay when the server is back.
- **Card:** none.
- **UK data residency:** yes, the data stays at home. Copies go wherever the owner puts the backups.
- **TLS and remote access (choose one; each needs owner approval):**
  - **Tailscale (recommended).** Only the household's own devices can reach the server, at home or away, and no router port is opened. The free Personal plan allows "up to 6 users" and "unlimited user devices" ([Tailscale pricing](https://tailscale.com/pricing?plan=personal); [free plans](https://tailscale.com/kb/1154/free-plans)). `tailscale cert` obtains a Let's Encrypt certificate for the device's tailnet name ([Tailscale HTTPS](https://tailscale.com/kb/1153/enabling-https)). The server then terminates TLS itself: `--mode production --tls-cert <file> --tls-key <file> --host <tailnet IP>`, so it depends on no proxy header. Notes: the device's name appears in public Certificate Transparency logs, so give it a neutral name. Let's Encrypt certificates are short-lived (weeks to months), and the server reads them at start, so restart it after each renewal; it refuses to start with an expired certificate. Whether HTTPS certificates are included in the free plan was not stated on the pages read.
  - **Cloudflare Tunnel.** No open ports; Cloudflare terminates TLS. The page says the Tunnel is "Available on all plans" ([Cloudflare Tunnel](https://developers.cloudflare.com/tunnel)). It needs a domain, and calendar traffic then passes through Cloudflare. Run the server with `--mode production --trusted-proxy 127.0.0.1` (cloudflared on the same device). Before relying on it, check that cloudflared sends `X-Forwarded-Proto: https`; the page read did not say.
  - Caddy with a public domain and router port forwarding is possible, but not recommended: it exposes the device to the internet.
- **Node 22:** official Node 22 Linux arm64 and x64 builds run on a Pi 5 and on ordinary PCs.
- **SSE:** works (a normal long-lived process).
- **Risks:** someone has to keep the operating system and Node updated. Hardware can fail, which is why off-device backups matter. A microSD card wears out, so prefer an SSD.

## B. Oracle Cloud Infrastructure Always Free (Ampere A1)

Source: [Always Free Resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm), [Free Tier FAQ](https://www.oracle.com/ae/cloud/free/faq/), [Regions](https://docs.oracle.com/en-us/iaas/Content/General/Concepts/regions.htm).

- **Compute:** "the first 1,500 OCPU hours and 9,000 GB hours per month for free", which for Always Free tenancies is "equivalent to 2 OCPUs and 12 GB of memory" (Ampere A1, Arm). There are also two AMD micro instances, each with 1/8 OCPU and 1 GB. Those are too small for the scrypt cost.
- **Persistence:** "a total of 200 GB of Block Volume storage, and five volume backups", boot volumes included, "in the home region".
- **Outbound data:** 10 TB a month.
- **Sleep or reclamation:** an instance counts as idle if, over 7 days, 95th-percentile CPU, network and (for A1) memory use are all under 20%. Idle instances "may be reclaimed by Oracle". **A household calendar server would usually count as idle.** The pages read did not say whether an account upgraded to pay-as-you-go is exempt; ask Oracle before relying on it.
- **Card:** required "for account setup and identity verification". Authorisation holds "do not result in actual charges". Always Free resources stay after the 30-day trial.
- **UK residency:** Always Free compute must be in the **home region**. OCI has UK South (London, `uk-london-1`) and UK West (Newport, `uk-cardiff-1`). Choose London at sign-up; the FAQ read does not say whether the home region can be changed later.
- **TLS:** server TLS with Let's Encrypt (needs a domain and port 443 open), Tailscale as in A, or OCI's Always Free load balancer (10 Mbps).
- **Node 22:** Linux arm64 builds; no code change. **SSE:** works.
- **Risks:** the reclamation rule above; a card on file; a cloud account with a third party holding household data; backups (the 5 volume backups) must be scheduled by the owner.

## C. Fly.io

Source: [Fly.io pricing](https://fly.io/pricing).

- **Cost:** the Free plan is "$0 / mo" and includes "$5 of usage, every month" (up to 3 Machines). **"Credit card required."** Anything over $5 is billed.
- **Machine:** shared-cpu-1x with 256 MB costs $0.0030 an hour, or $2.19 a month. **256 MB is too small** for two concurrent 128 MiB scrypt hashes, and a larger machine's price was not on the page read, so check that it fits within $5. A volume costs $0.15 per GB-month, billed on provisioned size. A dedicated IPv4 address costs $2 a month; a shared IPv4 address and IPv6 come at no listed cost.
- **Sleep:** if machines auto-stop, realtime breaks and the first request has to wait for the machine to start. Keep the machine running all month.
- **UK:** London is listed among the regions.
- **TLS:** Fly's proxy terminates TLS. Run `--mode production --trusted-proxy <Fly's proxy range>`, and confirm the range and the `X-Forwarded-Proto` header in Fly's documentation at deployment time (not checked here).
- **Node 22:** any version, in a container image. **Backups:** take them yourself (volume snapshots were not checked).

## D. Google Cloud Free Tier (e2-micro)

Source: [Free cloud features](https://docs.cloud.google.com/free/docs/free-cloud-features.md.txt).

- **Compute:** "1 non-preemptible e2-micro VM instance per month" **only in Oregon (us-west1), Iowa (us-central1) or South Carolina (us-east1)**. Disk: "30 GB-months standard persistent disk". Data out: "1 GB of outbound data transfer from North America" a month.
- **Card:** "A Google Cloud billing account is required"; the Free Trial needs a payment method.
- **UK residency:** **no.** The data would be in the US.
- Snapshot allowance and external IPv4 charges are not stated on that page. **Not recommended**, because the data would be held in the US.

## E. Cloudflare Workers + Durable Objects (Free)

Sources: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing), [Durable Objects data location](https://developers.cloudflare.com/durable-objects/reference/data-location/).

- **Free plan:** 100,000 requests a day, **10 ms CPU per HTTP request**, 128 MB memory. Durable Objects are available on Free "only with the SQLite storage backend": 100,000 requests a day, 13,000 GB-s a day, 5 million rows read and 100,000 written a day, 5 GB stored.
- **Why it does not fit today:** one scrypt hash at the server's cost takes about 0.3 s of CPU, 30 times the 10 ms limit. It cannot run on the Free plan.
- **What would have to change (any one of these):**
  1. **Workers Paid** ($5 a month minimum; up to 5 minutes CPU per request, default 30 s; 30 million CPU ms a month included). That is a recurring cost.
  2. **Move the expensive hash to the client** ("server relief"): the app runs scrypt and sends the result; the server stores and compares only a fast hash of it. The server must hand out per-account salts before sign-in, with fake salts for unknown e-mails so it does not reveal which accounts exist. This changes the security model and needs review.
  3. **Passkeys (WebAuthn)** instead of passwords. Verification is cheap, but this is a product and UI change.
  4. **An external identity provider**, which is another third-party service.
- **Other changes:** the store must move from `node:sqlite` to Durable Object SQL storage (synchronous, close to the current `SyncStore`), one object per household. Realtime would better use hibernatable WebSockets than SSE: an open SSE response is likely to keep the object active, and active duration counts against the 13,000 GB-s a day (not measured here). `handler.ts` is already Web-standard, so routing carries over.
- **Residency:** Durable Objects can be restricted to the `eu`, `us` or `fedramp` jurisdictions. There is **no UK-only option**. The `weur` location hint is "best effort and not a guarantee".
- **Node 22:** not applicable (Workers is not Node; there is no `node:sqlite`).

## F. Supabase Free

Sources: [pricing](https://supabase.com/pricing), [project pausing](https://supabase.com/docs/guides/platform/free-project-pausing).

- **Free plan:** "500 MB database size per project"; "Limit of 2 active projects"; 5 GB egress; **no automatic backups**.
- **Pausing:** projects "that show low activity over a 7-day period" are paused. A "few user requests to the database each day" usually prevents it. A household away on holiday could come back to a paused project. Restoring is a manual dashboard action, available "for up to 1 year after it was paused".
- **Fit:** the PostgreSQL migrations and RLS suite (`backend/migrations`, `backend/tests/rls.test.ts`) were written with this in mind. It would also need Supabase Auth instead of the server's own scrypt accounts, a PostgREST/RPC client transport (not built) and Supabase Realtime. A London region was not confirmed on the pages read.
- **Not recommended for zero cost:** no backups, pausing, and the most new code of any option.

## G. Render Free

Source: [Deploy for Free](https://render.com/docs/free).

Free web services spin down after "15 minutes without receiving any inbound traffic" and take "about one minute" to start again. They have "an ephemeral filesystem", and "Free web services cannot" have a persistent disk. **The SQLite database would be lost.** Free Postgres "expire[s] 30 days after creation". **Not suitable.**

## H. Deno Deploy

Source: [Deno Deploy pricing](https://deno.com/deploy/pricing).

The Free plan offers 1M requests a month and 1 GiB of Deno KV. It has no filesystem or SQLite, and the pricing page states that **"Deno Deploy will be sunset in April 2027"**. It would need a new store (KV) and is going away. **Not suitable.**

## Recommendation and conditions (for the owner)

1. **Option A, a home device with Tailscale, is the best zero-cost fit.** No code change, the data stays in the UK at home, no card, no sleeping. HTTPS without opening the router: run `--mode production` with Tailscale's certificate files. Needs: owner approval of Tailscale (an account), a device that stays on, and a backup routine with copies kept off the device.
2. **Option B, Oracle Cloud Always Free in London, if no home device is wanted.** No code change, UK region, generous resources. Needs: a card on file, a check with Oracle on the idle-reclamation rule, and scheduled volume backups.
3. Fly.io is close to free but depends on staying under $5 a month, with a card on file. Google Cloud keeps the data in the US. Cloudflare needs a password-hashing redesign or the paid plan. Supabase, Render and Deno Deploy do not fit without major changes or data loss.
4. Whichever is chosen: the browser shells must list the server's origin at build time (ISS-032). Backups must be kept off the server. Operation-log and tombstone retention, and session lifetime, are still owner decisions (ISS-025).
