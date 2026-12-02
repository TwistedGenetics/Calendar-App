# Independent engineering review 01 — Sprint 2
Reviewed 2026-12-02 at integration 46173af980d9f51b5d3dabdb3330348e08881f15. Owner authorises continued parallel work. Integration acceptance withheld; no main merge, production deployment, paid services or release. Evidence: docs/reviews/SPRINT-2-REVIEW-REQUEST.md; docs/ISSUES.md; GitHub Actions run 46797793518. Typecheck, unit tests, build passed CI; e2e failed; PWA and RLS skipped. Local reported counts not independently reproduced. Exact failing assertion not inspected.
## Decisions
- ADR-014 conditionally approved: only wasm-unsafe-eval where required, worker-src restricted to trusted local assets, no general unsafe-eval or remote executable code. Test CSP and real OCR under actual packaged shells. Local processing default.
- Approve drafting v0.3 consolidated contract, not unconditional acceptance. Deduplicate platform-005/rota-003; version and test migrations.
- Unknown rota coverage stays unknown; Longest windows duration-first. Timed absence may count as free only with confirmed coverage and absence semantics; test overlaps, buffers and unknown coverage.
- Install Tesseract CLI in CI; mandatory OCR tests cannot silently skip. Pin dependencies, commit lockfile, npm ci.
- ADR-017: copy-only changes in approved visual language allowed; no automatic rebaseline of unintended differences; record source and diff. Significant visual changes need owner approval.
- Native OCR approved in principle, pending dependency approval and real-device testing. No cloud OCR uploads.
## Limited static security review
Read backend/server/handler.ts, app.ts, node-adapter.ts, rate-limit.ts, scrypt.ts, main.ts and first portion of packages/sync/src/core/core.ts. Positive: hashed sessions, expiry/revocation, scrypt salt and constant-time comparison, ownership checks, revision checks, atomic transactions, CORS allowlist. Not a full security audit or independent execution.
- SL-SEC-001 HIGH: main.ts merely warns on non-loopback HTTP. Production mode must enforce HTTPS at public edge, explicitly configure trusted TLS termination, fail closed on insecure configuration; local synthetic mode allowed.
- SL-SEC-002 HIGH: node-adapter trusts rightmost XFF when trustProxy enabled; restrict trusted proxy addresses and validate forwarded IP, ensure direct clients cannot spoof rate-limit identity. Tests with trusted/untrusted peers.
- SL-SEC-003 MEDIUM: bound concurrent scrypt work and queues; resource tests for simultaneous authentication and malformed inputs; maintain password strength. Validate stored scrypt parameters and handle invalid values safely.
- SL-SEC-004 MEDIUM: SSE controller.enqueue ignores desiredSize; bound buffering, coalesce notifications/close slow clients, clean up drain/close listeners and timers, test disconnects and revocation. Consider global stream cap.
- SL-DATA-001 HIGH: ISS-031 restore must preserve notes/location and all event fields; test server/cache/offline undo and revision conflicts.
- SL-BUILD-001 HIGH: diagnose e2e failure; run all CI stages even where possible after failure for evidence; require green mandatory gates.
- SL-BUILD-002 MEDIUM: ISS-002 reproducible lockfile and npm ci.
## Next sprint
Continue independent workstreams; prioritize CI repair, security fixes, OCR activation and synthetic benchmark; report branches, commits, actual results, failures, limitations. Prepare zero-cost household server hosting comparison (no assumption that owner's Mac is always on), PWA hosting, SideStore/free signing and direct APK. Product decisions about hosting, paid services, IDs, credentials, dependency additions, lifecycle/retention and distribution remain owner decisions. No real data until appropriate privacy/security approval. No signing keys in repository.
