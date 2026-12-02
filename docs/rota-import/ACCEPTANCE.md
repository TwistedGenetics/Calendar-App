# Rota import: real-world acceptance tests (ISS-062)

How the product owner checks rota recognition on their own real rota photos and PDFs, on their own computer, without those documents or their contents leaving it. This is a protocol and a local tool; running it is the owner's decision and does not by itself pass any gate.

## Privacy and consent

- **Only the owner's own documents, with consent.** A rota shows colleagues' names and working patterns. Use only rotas you are allowed to keep, and only on your own computer. If in doubt about a colleague's data, cover their rows before photographing, or do not use that rota.
- **Files never leave the machine.** The harness reads files from a local folder and uses local recognition only (the app's vendored WebAssembly Tesseract, or the Tesseract command-line tool). It makes no network requests, uploads nothing and writes nothing except the report you ask for.
- **Files are never committed.** Put them in `packages/rota-import/acceptance/private/`. Everything in `packages/rota-import/acceptance/` except the harness source is git-ignored by the package's own `.gitignore` (and `private/` by the repository's), and a test checks this with `git check-ignore`. The harness refuses to read a truth file, or write a JSON report, in a folder git would commit. A folder outside the repository also works.
- **Delete them afterwards.** Run with `--delete-after`, or delete the documents and `truth.json` yourself when you are done. Do not sync the folder to cloud storage or back it up.
- **Reports hold counts only.** By default the output has no file names, names, dates, codes, times or recognised text: documents are "doc 1", "doc 2". `--details` (which fields were wrong, with their dates and values) and `--show-text` (what was read) are for your own screen only.

## Taking the photos

Use the phone camera as you would in the app, and include a mix: a good photo, an ordinary one and a difficult one.

1. Flat surface, the whole rota sheet in the frame with a little margin; your row and the header dates must be visible.
2. Straight on, not at a steep angle; even light; avoid glare on glossy paper and your own shadow.
3. Hold still until the text is sharp. Do not zoom digitally; move closer instead.
4. Export as JPEG or PNG (on iPhone, "Most Compatible" in Settings, Camera, Formats; HEIC is read by the iOS app's own recogniser, not by this harness). JPEG needs `sharp` available to Node (as for the benchmark: `SYNCLIFE_NPM_TOOLS`); PNG needs nothing. PDFs need pdf.js the same way; scanned PDFs also need `@napi-rs/canvas`.
5. Copy the files to `packages/rota-import/acceptance/private/` with plain names, for example `week-49.jpg`.

## Writing the ground truth

Create `packages/rota-import/acceptance/private/truth.json`. List, for each document, every day of **your** row that has an entry (leave blank days out), as the import should produce it: the date, the code from your template, and times only where the rota prints times different from your template.

```json
{
  "format": "synclife.rota-acceptance",
  "version": 1,
  "importedOn": "2026-12-02",
  "template": {
    "personAliases": ["Your name as printed", "Another way it is printed"],
    "zone": "Europe/London",
    "codes": [
      { "code": "E", "label": "Early", "kind": "shift", "start": "07:00", "end": "15:00", "breakMinutes": 30 },
      { "code": "N", "label": "Night", "kind": "shift", "start": "21:00", "end": "07:30" },
      { "code": "OFF", "label": "Rest day", "kind": "off" },
      { "code": "AL", "label": "Annual leave", "kind": "leave", "aliases": ["A/L", "HOL"] }
    ]
  },
  "otherNames": ["A colleague's name as printed", "Another colleague"],
  "documents": [
    { "file": "week-49.jpg", "entries": [
      { "date": "2026-12-07", "code": "E" },
      { "date": "2026-12-08", "code": "E", "start": "08:00", "end": "16:00" },
      { "date": "2026-12-09", "code": "OFF" }
    ] }
  ]
}
```

- `template` is the template you would use in the app (codes, kinds `shift`/`off`/`leave`, times, aliases).
- `otherNames` (optional, recommended): a few colleagues' names exactly as printed. They are used only to check that none of them appears anywhere in the output, and are never printed. Without it, leakage is reported as "not checked".
- `importedOn`: the day you would import the rota (the year of dates without a year depends on it).
- A shift that ends after midnight needs nothing extra: the overnight flag follows from the times.

The harness checks the file first and names any field it does not accept, without repeating its content.

## Running

From the repository root:

```sh
# Try it first on a synthetic set (fictional rotas rendered by Chrome; nothing personal):
node --import tsx packages/rota-import/acceptance/run.ts --synthetic /tmp/rota-acceptance-demo
node --import tsx packages/rota-import/acceptance/run.ts --dir /tmp/rota-acceptance-demo --delete-after

# Your own documents (default folder: packages/rota-import/acceptance/private):
node --import tsx packages/rota-import/acceptance/run.ts
node --import tsx packages/rota-import/acceptance/run.ts --details --show-text   # your screen only
node --import tsx packages/rota-import/acceptance/run.ts --engine cli --delete-after
```

Options: `--engine wasm|cli` (default `wasm`, the engine the app ships), `--target 0.85`, `--json <file>` (counts only unless `--details`/`--show-text`; refused in a folder git would commit), `--delete-after`. Exit code 0 = pass, 1 = fail, 2 = not run.

Per document the report gives: whether your row was found; truth entries; entries read; **exact** entries (date, kind, code, start, end and overnight all right); exact and importable without an answer; **wrong values** (a value read differently from the truth); **unresolved** entries (a field left for you to answer rather than guessed); **missing** days; **leaks** (colleague names found in the output); warning codes; time taken.

## Pass criteria (proposed)

| Criterion | Proposed value | Why |
|---|---|---|
| Wrong values | **0**, over all documents | A wrong shift that looks right is the harm to avoid; an empty field the user fills in is acceptable. |
| Colleague names in the output | **0** | Only the user's own row may be read. |
| Documents read | all (no document fails to read) | The user's row must be found in every rota they would really import. |
| Exact entries | **at least 85%** of truth entries over the set (proposed; the owner decides) | On the synthetic benchmark preprocessed photos give 90.9% (mild 100%, moderate 97%, hard 75%); real photos are expected to be somewhat harder, and the remaining entries must be unresolved (asked), never wrong. |

A run that meets the first three but not the exact-entry target is a usability finding (too many questions), not a safety failure. The owner approves the gate; the harness only measures.

## Reporting to ChatGPT (and anyone else)

Share **only** the default output: the counts table, the totals line and PASS/FAIL, plus the engine name and the number and kind of documents (for example "3 phone photos, 1 PDF"). It contains no names, dates, codes, times, file names or recognised text. Never share the documents, `truth.json`, or the output of `--details` or `--show-text`. To describe a failure, use general words ("a blank cell was read as a rest day", "the header month was wrong on a photo taken at an angle") without the rota's content.

## For developers

- Code: `packages/rota-import/acceptance/` (`harness.ts`, `truth.ts`, `run.ts`, `synthetic.ts`). The harness uses the same `createRotaAdapter` path as the app with the Node image decoder and a local engine.
- CI: `packages/rota-import/tests/acceptance.test.ts` checks the ignore rules with git, validates truth files, and runs the harness end to end on the synthetic set (with Chrome and the WebAssembly engine; with `SYNCLIFE_REQUIRE_OCR_TOOLS=1` a missing tool fails instead of skipping).
