# Roadmap and approval gates
These are acceptance milestones, not a sequential coding schedule. Parallel development is authorised under [PARALLEL.md](PARALLEL.md); independent streams may proceed after the shared contract baseline. Gate-dependent integration, production deployment and release remain subject to review and owner approval.
1. Static UI prototype: calendar views, filters, event details, rota upload/review mock, Together Time mock, responsive light/dark, accessibility. Synthetic data only. Gate: screenshots and owner visual approval.
2. Calendar domain: event schema, recurrence, time zone and permissions design, unit tests. Gate: independent review and owner approval.
3. Auth and sync: approved hosting, invitations, RLS, local queue and conflict handling, integration tests with two accounts and outsider. Gate: independent security/data integrity review.
4. Rota importer: local OCR baseline, templates, structured extraction, review/dedupe/revision/undo; synthetic benchmark. Gate: accuracy and privacy review, owner testing real rotas locally.
5. Smart features: Together Time, clashes, notifications, work hours, reminders; later optional shared lists/attachments. Gate: functional tests.
6. Packaging: macOS DMG (Apple Silicon; Intel if needed), iOS/Android via Capacitor; signing/distribution and costs agreed before publication. GitHub Actions builds, no credentials in repo. Gate: device tests.
7. Release: regression suite, backup/restore, offline/conflict tests, accessibility, privacy documentation, versioned release notes and rollback plan. Gate: owner sign-off.
Every workstream: branch, commit SHA, test evidence, screenshots when UI changed, known limitations, review request. No claims of deployment or test success without evidence. Maintain issue register, architecture decision log and changelog as implementation progresses. 
