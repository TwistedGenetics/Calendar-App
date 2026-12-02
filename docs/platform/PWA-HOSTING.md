# Zero-cost hosting for the PWA (ISS-045)

**Terms checked on 2 December 2026** from each provider's own pages (linked). Nothing has been hosted, deployed or signed up for; choosing and approving a host is an owner decision (external service). Overview of all install routes: [DISTRIBUTION.md](DISTRIBUTION.md).

## What the PWA needs from a host

| Need | Why | Our build |
| --- | --- | --- |
| HTTPS | Service workers and installation need a secure origin | Any of the hosts below |
| Static files only | No server code: `apps/web/dist` is plain files | `index.html`, `app.js`, `app.css`, `pwa.js`, `sw.js`, `manifest.webmanifest`, `icons/`, `ocr/` |
| About 8 MB | App shell about 0.9 MB (precached); on-device OCR 7.1 MB (`ocr/`, loaded only when a photo is first read, then cached after SHA-256 checks) | Largest file 4.1 MB (`ocr/eng.traineddata`) |
| CSP | The build always puts the policy in a `<meta>` tag, so it works on any host. Response headers add what a meta tag cannot: `frame-ancestors 'none'`, `X-Frame-Options`, `nosniff`, `Cache-Control: no-cache` for the page, worker, manifest and `ocr/` | `dist/_headers` (Cloudflare Pages / Netlify format) |
| Service-worker scope | `sw.js` sits next to `index.html` with scope `./`, so the app also works from a sub-path such as `https://user.github.io/repo/` | Verified at `/` only (headless Chrome) |
| `.wasm` type | Not required: the engine fetches the bytes and checks their SHA-256 | Hosts serve `application/wasm` by default anyway |

The OCR build's policy: `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; ... worker-src 'self'; ...`. `verify-pwa` reads a synthetic rota photo under **meta-only** delivery (as on GitHub Pages) as well as with the headers, with 0 violations either way. Without headers, the OCR worker script itself runs without a CSP of its own; it only loads the core from the app's own origin (checked in code) and the page's policy still governs which workers can start.

## Comparison

| | GitHub Pages | Cloudflare Pages | Netlify (Free) | Vercel (Hobby) |
| --- | --- | --- | --- | --- |
| Price | Free on GitHub Free for **public** repositories only; private repositories need Pro/Team/Enterprise ([about](https://docs.github.com/en/pages/getting-started-with-github-pages/about-github-pages), [limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)) | Free; "requests to static assets are free and unlimited" ([pricing](https://developers.cloudflare.com/pages/functions/pricing)) | Free, 300 credits/month, hard limit, no auto-recharge; projects pause until the next cycle when they run out ([credits](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/credit-based-pricing-plans/), [plans](https://www.netlify.com/pricing/personal-vs-free.md)) | Free ([Hobby](https://vercel.com/docs/plans/hobby)) |
| HTTPS / custom domain | Yes / yes (github.io or own domain) | Yes / up to 100 per project ([limits](https://developers.cloudflare.com/pages/platform/limits/)) | Yes / "Custom domains with SSL" | Yes / 50 per project |
| Our `_headers` (CSP header, `frame-ancestors`, nosniff, no-cache) | **No custom headers.** GitHub staff: "a `meta` tag unfortunately is the only way" (2023), "not an area that is being prioritized" (Jul 2024) ([discussion 54257](https://github.com/orgs/community/discussions/54257)). Framing protection and nosniff are lost | **Yes**, `_headers` read as is; max 100 rules, 2,000 characters per line ([headers](https://developers.cloudflare.com/pages/configuration/headers/)) | `_headers` format supported by Netlify (their docs page could not be fetched on 2 Dec: permission request not answered; re-check before choosing) | Not `_headers`: headers go in `vercel.json` ([vercel.json](https://vercel.com/docs/project-configuration/vercel-json)); our build does not write one yet |
| Limits that matter | Site 1 GB; soft 100 GB/month bandwidth; soft 10 builds/hour | 20,000 files; 25 MiB per file; 500 builds/month; 1 build at a time | Production deploy 15 credits, 1 GB transfer 20 credits, 10,000 requests 2 credits: about 20 deploys or 15 GB a month | 100 GB transfer, 1 M CDN requests, 100 deployments/day; over a limit you wait 30 days |
| Terms to note | "Not intended for or allowed to be used as a free web-hosting service to run your online business"; Pages sites should not handle **sensitive transactions such as passwords**. Our page carries the sync sign-in form, so this is a poor fit even though the password goes to our own server | None found that affect a two-person household app | None stated on the plan page; Netlify's Terms of Use not reviewed | Hobby is for personal, non-commercial use (Vercel terms). The fair-use examples did not render when fetched on 2 Dec; re-read before choosing |
| How to deploy without CI secrets | Branch or Pages workflow (a Pages workflow needs `pages: write`; our workflows are read-only by design) | Dashboard **Direct Upload** of `apps/web/dist`, or Git integration | Drag-and-drop deploy of the folder, or Git | CLI or Git |

Expected usage for two people: a first visit downloads about 0.9 MB, plus about 7.1 MB once when OCR is first used. Updates download only changed shell files (and the OCR files only when they change). That is far below every free limit above.

## Recommendation (owner decides)

1. **Cloudflare Pages**: free, unlimited static requests, honours `_headers` as built (CSP header with `frame-ancestors`, nosniff, no-cache rules), custom domain, and a dashboard upload of `apps/web/dist` needs no repository access and no CI secret.
2. Netlify Free also honours `_headers`. Watch the credit budget: every production deploy costs 15 of the 300 monthly credits.
3. Not recommended: GitHub Pages (no headers, public repository needed on the free plan, and the password-handling note) and Vercel Hobby (needs a `vercel.json` for headers).

Before the first deploy: run `npm run build && npm run build:web && npm run test:pwa`, upload `apps/web/dist`, then on a phone check HTTPS, install, offline reload and one synthetic photo read. Confirm with the browser's network tools that the response headers match `_headers`. Hosts may merge a header that `_headers` repeats, so look at `Content-Type` on `manifest.webmanifest` in particular.

**Owner decisions:** approve public hosting and pick the host; whether to use a custom domain; whether to ship the default OCR build or `--no-ocr` (the default needs `'wasm-unsafe-eval'`, approved under ADR-014's conditions).
