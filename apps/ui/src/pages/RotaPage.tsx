// Rota Import (mockup: mobile "Import Rota" camera viewfinder and "Review Shifts").
// Runs the REAL @synclife/rota-import pipeline: extract (OCR document -> DraftBatch
// with per-field evidence), reviseDraft (the user's answers), compare (additions,
// changes, duplicates, possible cancellations), approve (one atomic batch on the
// user's own work calendar) and undo. Photos come from PlatformServices (camera,
// file picker) and are read by the runtime's on-device OCR engine when it has one;
// "Try the sample rota" reads a synthetic OCR document through the same pipeline.
// Review rules: unknown fields are never invented, unresolved required fields block
// import, shifts missing from the new rota are only removed by explicit choice.
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import {
  LuCamera,
  LuCheck,
  LuCircleAlert,
  LuFileText,
  LuFolderOpen,
  LuImage,
  LuLock,
  LuMinus,
  LuScanLine,
  LuShieldCheck,
  LuSparkles,
  LuTriangleAlert,
  LuUndo2,
  LuZap,
} from 'react-icons/lu';
import type { DraftBatch, LocalTime, PickedFile, RotaInput, RotaTemplate, RotaWarning } from '@synclife/contracts';
import type { DraftChanges } from '@synclife/rota-import';
import { useStore } from '../state/store';
import { formatShortDate, minutesToHHMM, parseDateKey, parseHHMM } from '../domain/dates';
import { toInstant } from '../domain/zoned';
import {
  approvalDecisions,
  emptyChoices,
  importCounts,
  planRestMarkers,
  reviewRows,
  summaryText,
  uncertainTime,
  type ImportCounts,
  type ReviewRow,
  type RotaRow,
  type RowChoices,
  type RowStatus,
} from '../domain/rota';
import { canImportRota } from '../domain/permissions';
import type { CalendarId } from '../domain/types';
import { SHIFT_TEMPLATE, shiftDef } from '../data/demo';
import { sampleRota, type SampleRota } from '../data/sampleRota';
import { templateFor } from '../services/rota';
import { READ_TIMEOUT_MS, readProblemText, type ReadPhase } from '../services/rotaReader';
import { importUndoExpired, importUndoExpiredText, importUndoUntilText } from '../model/importUndo';
import { randomUuid } from '../domain/ids';
import { calVars, OwnerDot } from '../components/ui';
import { MobileTopBar } from '../components/MobileBar';
import { SampleRotaImage } from './SampleRotaImage';
import { RotaPhoto } from './RotaPhoto';

type Stage = 'upload' | 'processing' | 'review' | 'done';

interface Source {
  name: string;
  kind: 'sample' | 'image' | 'pdf';
  url?: string;
}

interface Review {
  batch: DraftBatch;
  template: RotaTemplate;
  /** The synthetic sample this batch was read from (for the drawn thumbnail), if any. */
  sample: SampleRota | null;
}

const MAX_BYTES = 25 * 1024 * 1024;
const ACCEPT = ['image/*', 'application/pdf'];
const STEPS = ['Read the text on the rota', 'Find your row and the date headers', 'Read shift codes against your template', 'Compare with your calendar'];

const STATUS_TEXT: Record<RowStatus, string> = {
  new: 'New',
  changed: 'Changed',
  duplicate: 'Already added',
  cancelled: 'Not on new rota',
  off: 'Rest day',
  leave: 'Leave',
};


function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

export function RotaPage({ mobile }: { mobile?: boolean }) {
  const { state, dispatch, commands, platform, rota, reader } = useStore();
  const [stage, setStage] = useState<Stage>('upload');
  const [source, setSource] = useState<Source | null>(null);
  const [step, setStep] = useState(0);
  /** Real progress of the read (ISS-028): the first step stays active until the text has been read. */
  const [phase, setPhase] = useState<ReadPhase | 'done'>('checking');
  const [elapsed, setElapsed] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const cancelRef = useRef<AbortController | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [readFailure, setReadFailure] = useState<string | null>(null);
  const [choices, setChoices] = useState<RowChoices>(emptyChoices);
  const [focusRow, setFocusRow] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [result, setResult] = useState<{ batchId: string; counts: ImportCounts } | null>(null);
  const run = useRef(0);

  const destinationId = `${state.currentUser}-work` as CalendarId;
  const destination = state.calendars[destinationId];
  const allowed = canImportRota(destination, state.currentUser);
  const me = state.household.members[state.currentUser];
  const member = state.currentUser === 'jamie' ? 'first' : 'second';
  const preview = useMemo(() => sampleRota(state.now, member, me.name), [state.now, member, me.name]);
  const template = useMemo(() => templateFor(state.household.actingUserId, me.name, 'Europe/London'), [state.household.actingUserId, me.name]);

  // The photo shown beside the review exists only as ONE object URL on this device, owned here:
  // created once when the file has been read, revoked exactly once (after review by default,
  // on Discard / Start again / Cancel / a failed read, and when leaving the page).
  const imageUrl = useRef<string | null>(null);
  const releaseImage = () => {
    if (imageUrl.current) URL.revokeObjectURL(imageUrl.current);
    imageUrl.current = null;
    setSource((src) => (src?.url ? { ...src, url: undefined } : src));
  };
  useEffect(
    () => () => {
      if (imageUrl.current) URL.revokeObjectURL(imageUrl.current);
      imageUrl.current = null;
    },
    [],
  );

  // Switching account restarts the flow so the destination is always the user's own calendar.
  useEffect(() => {
    run.current++;
    cancelRef.current?.abort();
    setStage('upload');
    setReview(null);
    setResult(null);
  }, [state.household.actingUserId]);

  // Leaving the page stops a read that is still running (the engine gets the abort).
  useEffect(() => () => cancelRef.current?.abort(), []);

  // Processing: the pipeline runs while the steps are shown; review opens when both are done.
  // A failed read returns to the upload screen at once with its message.
  useEffect(() => {
    if (stage !== 'processing') return;
    if (readFailure) {
      setStage('upload');
      setError(readFailure);
      return;
    }
    if (step >= STEPS.length && review) {
      setEditing(false);
      setStage('review');
      return;
    }
    // "Read the text on the rota" stays active until the engine has actually read it.
    const ceiling = phase === 'checking' || phase === 'recognising' ? 0 : STEPS.length;
    if (step >= Math.min(STEPS.length, ceiling)) return;
    const t = setTimeout(() => setStep((x) => x + 1), 380);
    return () => clearTimeout(t);
  }, [stage, step, review, readFailure, phase]);

  // Long reads (the first one also loads recognition data) show how long they have taken.
  useEffect(() => {
    setElapsed(0);
    if (stage !== 'processing' || phase !== 'recognising') return;
    const t = setInterval(() => setElapsed((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [stage, phase]);

  /** `input` reads the file; `preview` is the photo to show beside the review (images only). */
  const begin = (src: Source, input: () => Promise<{ doc: RotaInput; preview?: Blob } | null>, sample: SampleRota | null) => {
    const id = ++run.current;
    releaseImage();
    cancelRef.current?.abort();
    const cancel = new AbortController();
    cancelRef.current = cancel;
    setError(null);
    setNotice(null);
    setReadFailure(null);
    setReview(null);
    setChoices(emptyChoices());
    setImportError(null);
    setSource(src);
    setStep(0);
    setPhase('checking');
    setStage('processing');
    void (async () => {
      const got = await input().catch(() => null);
      if (id !== run.current) return;
      if (!got) {
        setSource(null);
        setReadFailure('That file couldn’t be opened. Try another photo or screenshot.');
        return;
      }
      const doc = got.doc;
      if (got.preview) {
        // Shown beside the review on this device only (never uploaded).
        imageUrl.current = URL.createObjectURL(got.preview);
        const url = imageUrl.current;
        setSource((current) => (current ? { ...current, url } : current));
      }
      const r = await reader.read(doc, template, { calendarId: destination.contractId, now: toInstant(state.now) }, { signal: cancel.signal, timeoutMs: READ_TIMEOUT_MS, onPhase: (p) => id === run.current && setPhase(p) });
      if (id !== run.current) return;
      if (!r.ok) {
        // Nothing to review: the photo is released straight away (privacy default).
        releaseImage();
        setSource(null);
        setReadFailure(readProblemText(r.problem, src.name, READ_TIMEOUT_MS, r.message));
        return;
      }
      setPhase('done');
      setReview({ batch: r.batch, template, sample });
    })();
  };

  /** Cancel: the engine is told to stop, the photo is released, and nothing is saved. */
  const cancelReading = () => {
    run.current++;
    cancelRef.current?.abort();
    cancelRef.current = null;
    releaseImage();
    setSource(null);
    setStage('upload');
    setNotice(readProblemText('cancelled', ''));
  };

  const trySample = () =>
    begin({ name: 'Synthetic sample rota', kind: 'sample' }, async () => ({ doc: { kind: 'ocr', name: 'Synthetic sample rota', document: preview.document } }), preview);

  const acceptFile = (file: PickedFile | null) => {
    if (!file) return;
    const isImage = file.mimeType.startsWith('image/');
    const isPdf = file.mimeType === 'application/pdf';
    if (!isImage && !isPdf) {
      setError(`“${file.name}” isn’t a photo, screenshot or PDF. Try a JPG, PNG, HEIC or PDF.`);
      return;
    }
    if (file.size > MAX_BYTES) {
      setError(`“${file.name}” is larger than 25 MB.`);
      return;
    }
    begin(
      { name: file.name, kind: isPdf ? 'pdf' : 'image' },
      async () => {
        const bytes = await file.bytes();
        if (isPdf) return { doc: { kind: 'pdf', name: file.name, bytes } };
        return { doc: { kind: 'image', name: file.name, mimeType: file.mimeType, bytes }, preview: new Blob([new Uint8Array(bytes)], { type: file.mimeType }) };
      },
      null,
    );
  };

  const pickWith = async (how: 'camera' | 'file' | 'library') => {
    setError(null);
    try {
      const file =
        how === 'camera' && platform.capturePhoto ? await platform.capturePhoto() : await platform.pickFile({ accept: how === 'file' ? ACCEPT : ['image/*'] });
      acceptFile(file);
    } catch (e) {
      const code = (e as { code?: string }).code;
      setError(
        code === 'unsupported_type'
          ? 'That file isn’t a photo, screenshot or PDF. Try a JPG, PNG, HEIC or PDF.'
          : code === 'file_too_large'
            ? 'That file is larger than 25 MB.'
            : code === 'permission_denied'
              ? 'SYNC LIFE isn’t allowed to use the camera or photos. Change this in your device settings.'
              : 'The file couldn’t be opened. Try again.',
      );
    }
  };

  /** Dropped or pasted files (browser and desktop), checked like picked files. */
  const domFile = (file: File | undefined) => {
    if (!file) return;
    acceptFile({ name: file.name, mimeType: file.type, size: file.size, bytes: async () => new Uint8Array(await file.arrayBuffer()) });
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDrag(false);
    domFile(e.dataTransfer.files?.[0]);
  };

  useEffect(() => {
    if (stage !== 'upload') return;
    const onPaste = (e: ClipboardEvent) => domFile([...(e.clipboardData?.files ?? [])][0]);
    addEventListener('paste', onPaste);
    return () => removeEventListener('paste', onPaste);
  });

  const reset = () => {
    run.current++;
    cancelRef.current?.abort();
    releaseImage();
    setSource(null);
    setReview(null);
    setResult(null);
    setImportError(null);
    setRowError(null);
    setStage('upload');
  };

  const existing = useMemo(() => Object.values(state.records).filter((e) => !e.deletedAt), [state.records]);
  const proposal = useMemo(() => (review ? rota.compare(review.batch, existing) : null), [review, existing, rota]);
  const rows: ReviewRow[] = useMemo(() => (review && proposal ? reviewRows(review.batch, proposal, existing, choices) : []), [review, proposal, existing, choices]);
  const issueCount = rows.reduce((n, r) => n + r.issues.length, 0);
  const included = rows.filter((r) => r.include);
  const counts = useMemo(() => (proposal ? importCounts(rows, proposal) : null), [rows, proposal]);
  const changeCount = counts ? counts.added + counts.changed + counts.removed : 0;

  // ---- the user's answers: revised through the pipeline (reviseDraft), choices kept here
  const revise = (draftId: string, changes: DraftChanges) => {
    if (!review) return;
    const r = rota.reviseDraft(review.batch, draftId, changes);
    if (!r.ok) {
      setRowError(r.error.message);
      return;
    }
    setRowError(null);
    setReview({ ...review, batch: r.value });
  };
  const handlers: RowHandlers = {
    toggle: (id) =>
      setChoices((c) => {
        const excluded = new Set(c.excluded);
        if (excluded.has(id)) excluded.delete(id);
        else excluded.add(id);
        return { ...c, excluded };
      }),
    decide: (id, decision) => setChoices((c) => ({ ...c, decisions: new Map(c.decisions).set(id, decision) })),
    covers: (id, replaces) =>
      setChoices((c) => {
        const coversWork = new Set(c.coversWork);
        if (replaces) coversWork.add(id);
        else coversWork.delete(id);
        return { ...c, coversWork };
      }),
    code: (id, code) => revise(id, { code }),
    time: (row, field, text) => {
      const minutes = parseHHMM(text);
      const value: LocalTime | null = minutes === null ? null : (minutesToHHMM(minutes) as LocalTime);
      if (minutes === null && text.trim() !== '') {
        setRowError('Use 24-hour time, e.g. 09:30.');
        return;
      }
      const current = row[field].value;
      if (value !== null && current === minutes && row[field].confidence === 'high') return;
      // Confirming or correcting one time also confirms the row's other uncertain time.
      const other = field === 'start' ? 'end' : 'start';
      const changes: DraftChanges = { [field]: value };
      if (value !== null && row[other].confidence === 'medium' && row[other].value !== null) changes[other] = minutesToHHMM(row[other].value!) as LocalTime;
      revise(row.id, changes);
    },
  };

  const doImport = async () => {
    if (!review || !proposal || !counts || issueCount > 0 || !allowed || importing) return;
    setImporting(true);
    setImportError(null);
    const markers = planRestMarkers(review.batch, rows, review.template, randomUuid, proposal);
    // One atomic batch through @synclife/rota-import approve(): everything is imported or nothing is.
    const r = await commands.importRota({
      batch: review.batch,
      proposal,
      decisions: approvalDecisions(rows, proposal),
      markers,
      counts,
      calendarId: destinationId,
      coverageUntil: review.batch.dateRange?.end ?? null,
    });
    setImporting(false);
    if (!r.ok) {
      setImportError(commands.explain(r.error, 'import'));
      return;
    }
    setResult({ batchId: r.value.id, counts });
    if (state.privacy.deleteRotaImages) releaseImage();
    setStage('done');
  };

  const sampleImage = (sample: SampleRota, focus: number | null) =>
    sample.layout === 'week-table' ? (
      <RotaPhoto title={sample.title} entries={sample.dates.map((d, i) => ({ id: d, date: parseDateKey(d)!, code: sample.cells[i]!.drawn }))} focusRow={focus} />
    ) : (
      <SampleRotaImage dates={sample.dates.map((d) => parseDateKey(d)!)} codes={sample.cells.map((c) => c.drawn)} personLabel={sample.personLabel} focusColumn={focus} />
    );

  const errorLine = error ? (
    <p className="error-text rota-error" role="alert">
      <LuCircleAlert aria-hidden="true" /> {error}
    </p>
  ) : notice ? (
    <p className="hint rota-error" role="status">
      {notice}
    </p>
  ) : null;

  const shell = (title: string, body: ReactNode, onBack?: () => void, headerAction?: ReactNode) =>
    mobile ? (
      <div className="m-screen">
        <MobileTopBar title={title} onBack={onBack ?? (() => dispatch({ type: 'navigate', route: 'calendar' }))} backLabel={onBack ? 'Back' : 'Back to calendar'} />
        <div className="m-screen-body">{body}</div>
      </div>
    ) : (
      <div className="page">
        <div className="page-header">
          <div>
            <h1 className="page-title">{title}</h1>
            <p className="page-sub">Turn a photo, screenshot or PDF of your rota into shifts. You check everything before anything is saved, and imports only go into your own work calendar.</p>
          </div>
          {headerAction}
        </div>
        <div className="page-pad">{body}</div>
      </div>
    );

  const details = <ImportDetails destinationId={destinationId} />;

  // ---------------------------------------------------------------- Upload: camera viewfinder
  if (stage === 'upload') {
    const viewfinder = (
      <div
        className={`viewfinder ${drag ? 'drag' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={onDrop}
      >
        <div className="viewfinder-frame">
          {preview.layout === 'week-table' ? (
            <RotaPhoto title={preview.title} entries={preview.dates.map((d, i) => ({ id: d, date: parseDateKey(d)!, code: preview.cells[i]!.drawn }))} focusRow={null} tall={mobile} />
          ) : (
            sampleImage(preview, null)
          )}
          <span className="vf-corner tl" aria-hidden="true" />
          <span className="vf-corner tr" aria-hidden="true" />
          <span className="vf-corner bl" aria-hidden="true" />
          <span className="vf-corner br" aria-hidden="true" />
        </div>
      </div>
    );
    if (mobile) {
      return shell(
        'Import Rota',
        <div className="m-import">
          {viewfinder}
          <p className="m-import-caption">
            Take a photo of your rota
            <br />
            (or choose from your library)
          </p>
          <button type="button" className="link-btn m-sample" onClick={trySample} disabled={!allowed}>
            <LuSparkles aria-hidden="true" />
            Try the sample rota
          </button>
          {errorLine}
          <div className="camera-controls">
            <button type="button" className="cam-btn" aria-label="Choose from library" onClick={() => void pickWith('library')}>
              <LuImage aria-hidden="true" />
            </button>
            <button type="button" className="shutter" aria-label="Take photo" onClick={() => void pickWith('camera')}>
              <span aria-hidden="true" />
            </button>
            <button type="button" className="cam-btn" aria-label="Flash (not available)" disabled>
              <LuZap aria-hidden="true" />
            </button>
          </div>
        </div>,
      );
    }
    return shell(
      'Rota Import',
      <div className="rota-layout">
        <section className="card rota-capture" aria-label="Capture a rota">
          {viewfinder}
          <p className="rota-capture-caption">Take a photo of your rota, choose a file, or drop a photo, screenshot or PDF onto the frame. You can also paste a screenshot.</p>
          <div className="rota-capture-actions">
            <button type="button" className="btn btn-outline" onClick={() => void pickWith('camera')}>
              <LuCamera aria-hidden="true" />
              Take photo
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void pickWith('file')}>
              <LuFolderOpen aria-hidden="true" />
              Choose file
            </button>
            <button type="button" className="link-btn" onClick={trySample} disabled={!allowed}>
              <LuSparkles aria-hidden="true" />
              Try the sample rota
            </button>
          </div>
          <div className="formats" aria-label="Supported formats">
            <span className="badge">Photo</span>
            <span className="badge">Screenshot</span>
            <span className="badge">PDF</span>
            <span className="badge">CSV / XLSX later</span>
          </div>
          {errorLine}
        </section>
        {details}
      </div>,
    );
  }

  // ---------------------------------------------------------------- Processing
  if (stage === 'processing') {
    const photo = source?.kind === 'image';
    return shell(
      mobile ? 'Import Rota' : 'Rota Import',
      <div className={mobile ? 'm-pad' : 'rota-layout'}>
        <section className="card" aria-labelledby="proc-title" aria-busy="true">
          <div className="card-head">
            <h2 className="card-title" id="proc-title">
              <LuScanLine aria-hidden="true" />
              Reading {source?.kind === 'sample' ? 'the sample rota' : `“${source?.name}”`}
            </h2>
            <span className="badge">
              <LuShieldCheck aria-hidden="true" />
              Stays on this device
            </span>
          </div>
          <div className="card-body proc-body">
            <ol className="steps" aria-live="polite">
              {STEPS.map((label, i) => (
                <li key={label} className={i < step ? 'done' : i === step ? 'active' : ''}>
                  <span className="dot">{i < step ? <LuCheck aria-hidden="true" /> : null}</span>
                  {label}
                </li>
              ))}
            </ol>
            {photo && step === 0 ? (
              <p className="hint proc-status">
                {phase === 'recognising' ? 'Reading the text on this device. Nothing is uploaded.' : 'Preparing the photo on this device.'}
                {phase === 'recognising' && elapsed >= 3 ? <span aria-hidden="true"> {elapsed} s</span> : null}
              </p>
            ) : null}
            {photo ? (
              <div className="done-actions">
                <button type="button" className="btn btn-outline" onClick={cancelReading}>
                  Cancel
                </button>
              </div>
            ) : null}
            <SourceThumb source={source} image={source?.kind === 'sample' ? sampleImage(preview, null) : null} />
          </div>
        </section>
        {mobile ? null : details}
      </div>,
      photo ? cancelReading : reset,
    );
  }

  // ---------------------------------------------------------------- Done
  if (stage === 'done' && result) {
    const batch = state.imports.find((b) => b.id === result.batchId);
    return shell(
      mobile ? 'Review Shifts' : 'Rota Import',
      <section className="card done-card" aria-labelledby="done-title">
        <div className="card-head">
          <h2 className="card-title" id="done-title">
            <LuCheck aria-hidden="true" />
            {batch?.undone ? 'Import undone' : batch?.undoPending ? 'Undo waiting for a connection' : `Rota imported into ${destination.name}`}
          </h2>
        </div>
        <div className="card-body done-body">
          <div className="review-head">
            <span className="badge accent">+{result.counts.added} added</span>
            <span className="badge warn">{result.counts.changed} changed</span>
            <span className="badge danger">{result.counts.removed} removed</span>
            <span className="badge">{result.counts.skipped} unchanged or skipped</span>
          </div>
          <p className="muted">
            {state.privacy.deleteRotaImages ? 'The original image has been discarded from this device. ' : ''}
            {batch?.undoPending
              ? 'The import will be undone in one step when you’re back online. Until then its shifts stay in your calendar.'
              : batch && !batch.undone && importUndoExpired(batch, state.now, state.retentionDays)
                ? importUndoExpiredText(state.retentionDays)
                : batch && !batch.undone
                  ? importUndoUntilText(batch, state.now, state.retentionDays)
                  : 'The whole import is one batch, so you can undo it in one step.'}
          </p>
          <div className="done-actions">
            {!batch?.undone && !batch?.undoPending && !(batch && importUndoExpired(batch, state.now, state.retentionDays)) ? (
              <button type="button" className="btn" onClick={() => void commands.undoImport(result.batchId)}>
                <LuUndo2 aria-hidden="true" />
                Undo import
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                const first = review?.batch.dateRange?.start;
                if (first) dispatch({ type: 'setCursor', date: parseDateKey(first)! });
                dispatch({ type: 'setView', view: mobile ? 'agenda' : 'week' });
              }}
            >
              View in calendar
            </button>
            <button type="button" className="btn btn-ghost" onClick={reset}>
              Scan another
            </button>
          </div>
        </div>
      </section>,
      reset,
    );
  }

  if (!review || !proposal || !counts) return null;
  const focusIndex = focusRow ? rows.findIndex((r) => r.id === focusRow) : -1;
  const uncertain = rows.flatMap((r) => {
    const pct = uncertainTime(r);
    return pct === null ? [] : [{ row: r, pct }];
  });
  const found = review.batch.shifts.length;
  const warnings = review.batch.warnings;

  const reviewSheet = (
    <ReviewSheet
      rows={rows}
      editing={editing}
      focusRow={focusRow}
      onFocusRow={setFocusRow}
      handlers={handlers}
      uncertain={uncertain}
      footer={
        <>
          <div className="rv-summary" role="status">
            {importError ? (
              <span className="rv-error" role="alert">
                {importError}
              </span>
            ) : rowError ? (
              <span className="rv-error" role="alert">
                {rowError}
              </span>
            ) : found === 0 ? (
              <span className="rv-error">Nothing to import from this rota.</span>
            ) : issueCount > 0 ? (
              <span className="rv-error">Answer {plural(issueCount, 'question')} marked in red to continue.</span>
            ) : (
              <span>{summaryText(counts)} Shifts missing from the new rota are only removed if you choose to.</span>
            )}
          </div>
          <div className="rv-actions">
            <button
              type="button"
              className="rv-secondary"
              aria-pressed={editing}
              onClick={() => {
                setEditing((v) => !v);
                const target = uncertain[0]?.row ?? rows[0];
                if (!editing && target) setTimeout(() => document.querySelector<HTMLInputElement>(`[data-row="${target.id}"][data-field="start"]`)?.focus(), 30);
              }}
            >
              {editing ? 'Done Editing' : 'Edit Time'}
            </button>
            <button type="button" className="btn btn-primary rv-import" disabled={issueCount > 0 || !allowed || changeCount === 0 || importing} aria-busy={importing} onClick={() => void doImport()}>
              Import {plural(included.length, 'Shift')}
            </button>
          </div>
          {!mobile ? (
            <button type="button" className="btn btn-ghost rv-discard" onClick={reset}>
              Discard
            </button>
          ) : null}
        </>
      }
    />
  );

  const intro = (
    <p className="rv-intro">
      We found {plural(found, 'shift')} in your rota.
      <br />
      Check the times below and confirm.
    </p>
  );
  const warningList = warnings.length ? <RotaWarnings warnings={warnings} /> : null;
  const personRow = review.batch.personRow.value ? `${review.batch.personRow.value}${review.sample ? ` ${review.sample.rowNote}` : ''}` : 'Not found';
  const range = review.batch.dateRange;

  if (mobile) {
    return (
      <div className="m-screen">
        <MobileTopBar title="Review Shifts" onBack={reset} backLabel="Back to Import Rota" />
        <div className="m-screen-body m-review">
          {intro}
          {warningList}
          {reviewSheet}
        </div>
      </div>
    );
  }

  return shell(
    'Review Shifts',
    <div className="review-layout">
      <section className="card" aria-labelledby="src-title">
        <div className="card-head">
          <h2 className="card-title" id="src-title">
            <LuImage aria-hidden="true" />
            Source evidence
          </h2>
          <span className="badge">
            <LuShieldCheck aria-hidden="true" />
            Stays on this device
          </span>
        </div>
        <div className="card-body src-body">
          {review.sample ? <div className="source-preview">{sampleImage(review.sample, focusIndex >= 0 ? focusIndex : null)}</div> : <SourceThumb source={source} image={null} />}
          <p className="hint">Select a row to highlight it on the rota.</p>
          <dl className="kv">
            <dt>Your row</dt>
            <dd>{personRow}</dd>
            <dt>Dates</dt>
            <dd>
              {range ? (
                <>
                  {formatShortDate(parseDateKey(range.start)!)} – {formatShortDate(parseDateKey(range.end)!)} {parseDateKey(range.end)!.getFullYear()}
                </>
              ) : (
                'Not found'
              )}
            </dd>
            <dt>Saving to</dt>
            <dd style={calVars(destinationId)}>
              <OwnerDot cal={destination} /> {destination.name}
            </dd>
          </dl>
          {warningList}
        </div>
      </section>
      <section className="rv-panel" aria-labelledby="rows-title">
        <h2 className="sr-only" id="rows-title">
          Review shifts
        </h2>
        {intro}
        {reviewSheet}
      </section>
    </div>,
    reset,
    <button type="button" className="btn btn-outline" onClick={reset}>
      Start again
    </button>,
  );
}

function RotaWarnings({ warnings }: { warnings: RotaWarning[] }) {
  return (
    <ul className="rv-warnings" aria-label="Things to check">
      {warnings.map((w) => (
        <li key={`${w.code}:${w.message}`}>
          <LuTriangleAlert aria-hidden="true" />
          {w.message}
        </li>
      ))}
    </ul>
  );
}

function ImportDetails({ destinationId }: { destinationId: CalendarId }) {
  const { state, commands, ocrEngine } = useStore();
  const destination = state.calendars[destinationId];
  return (
    <section className="card" aria-labelledby="dest-title">
      <div className="card-head">
        <h2 className="card-title" id="dest-title">
          <LuShieldCheck aria-hidden="true" />
          Import details
        </h2>
      </div>
      <div className="card-body details-body">
        <dl className="kv">
          <dt>Destination</dt>
          <dd style={calVars(destinationId)}>
            <OwnerDot cal={destination} />
            {destination.name}
            <span className="badge">
              <LuLock aria-hidden="true" />
              Your calendar only
            </span>
          </dd>
          <dt>Template</dt>
          <dd>{SHIFT_TEMPLATE.name}</dd>
          <dt>Processing</dt>
          <dd>{ocrEngine ? 'On this device' : 'On this device (sample only)'}</dd>
          <dt>Original image</dt>
          <dd>{state.privacy.deleteRotaImages ? 'Deleted after review' : 'Kept on this device'}</dd>
        </dl>
        <div className="notice" role="note">
          <LuSparkles aria-hidden="true" />
          <span>
            {ocrEngine ? (
              <>
                <strong>On-device reading:</strong> photos are read on this device and never uploaded. You check every shift before anything is saved.
              </>
            ) : (
              <>
                <strong>Sample only:</strong> this device can’t read photos yet. The sample rota is read by the same import pipeline; nothing leaves this device.
              </>
            )}
          </span>
        </div>
        {state.imports.length > 0 ? (
          <div className="recent-imports">
            <h3>Recent imports</h3>
            {state.imports.slice(0, 3).map((b) => (
              <div key={b.id} className="recent-import">
                <span>
                  {plural(b.addedCount, 'entry', 'entries')} · {state.calendars[b.calendarId].name}
                  {b.undone ? ' · undone' : b.undoPending ? ' · undo waiting to sync' : importUndoExpired(b, state.now, state.retentionDays) ? ' · too old to undo' : ''}
                </span>
                {!b.undone && !b.undoPending && !importUndoExpired(b, state.now, state.retentionDays) ? (
                  <button type="button" className="btn btn-sm" onClick={() => void commands.undoImport(b.id)}>
                    <LuUndo2 aria-hidden="true" />
                    Undo
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}

function SourceThumb({ source, image }: { source: Source | null; image: ReactNode }) {
  if (!source) return null;
  if (source.kind === 'sample') return <div className="source-preview">{image}</div>;
  if (source.kind === 'image' && source.url) {
    return (
      <div className="source-preview">
        <img src={source.url} alt={`Your upload: ${source.name}`} />
      </div>
    );
  }
  return (
    <div className="notice">
      <LuFileText aria-hidden="true" />
      <span>
        <strong>{source.name}</strong>
        {source.url === undefined && source.kind === 'image' ? ' (image discarded)' : ''}
        <br />
        The original isn’t shown, so it stays private.
      </span>
    </div>
  );
}

// ---------------------------------------------------------------- Review list (light surface, both themes)

interface RowHandlers {
  toggle(id: string): void;
  decide(id: string, decision: 'keep' | 'remove'): void;
  /** rota-004: the owner's answer to "does this leave replace your shifts that day?". */
  covers(id: string, replaces: boolean): void;
  /** Revises the code through rota-import reviseDraft (times follow the template). */
  code(id: string, code: string): void;
  time(row: RotaRow, field: 'start' | 'end', text: string): void;
}

const dateText = (row: RotaRow) => (row.date ? formatShortDate(row.date).replace(',', '') : 'Unknown date');

function TimeInput({ label, field, row, onCommit }: { label: string; field: 'start' | 'end'; row: RotaRow; onCommit: (text: string) => void }) {
  const f = row[field];
  const [text, setText] = useState(f.value === null ? '' : minutesToHHMM(f.value));
  useEffect(() => setText(f.value === null ? '' : minutesToHHMM(f.value)), [f.value]);
  return (
    <input
      className="rv-input"
      inputMode="numeric"
      placeholder="HH:MM"
      aria-label={`${label} for ${dateText(row)}`}
      data-conf={f.confidence}
      data-row={row.id}
      data-field={field}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => onCommit(text)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onCommit(text);
      }}
    />
  );
}

function CodeSelect({ row, onCode }: { row: RotaRow; onCode: (code: string) => void }) {
  return (
    <select className="rv-select" aria-label={`Shift code for ${dateText(row)}`} data-conf={row.code.confidence} value={row.code.value ?? ''} onChange={(e) => e.target.value && onCode(e.target.value)}>
      {row.code.value === null ? <option value="">?</option> : null}
      {SHIFT_TEMPLATE.codes.map((c) => (
        <option key={c.code} value={c.code}>
          {c.kind === 'off' ? 'Off' : c.short}
        </option>
      ))}
    </select>
  );
}

function ReviewSheet({
  rows,
  editing,
  focusRow,
  onFocusRow,
  handlers,
  uncertain,
  footer,
}: {
  rows: ReviewRow[];
  editing: boolean;
  focusRow: string | null;
  onFocusRow: (id: string) => void;
  handlers: RowHandlers;
  uncertain: { row: RotaRow; pct: number }[];
  footer: ReactNode;
}) {
  return (
    <div className="rv-sheet">
      <ul className="rv-list" aria-label="Shifts found">
        {rows.map((r) => (
          <ReviewItem key={r.id} row={r} editing={editing} focused={focusRow === r.id} onFocusRow={() => onFocusRow(r.id)} handlers={handlers} />
        ))}
      </ul>
      {uncertain.map(({ row, pct }) => (
        <div key={row.id} className="rv-uncertain" role="note">
          <LuTriangleAlert aria-hidden="true" />
          <div>
            <strong>Uncertain time</strong>
            <p>
              The time for {dateText(row)} may be incorrect ({pct}% confidence). Please check and adjust.
            </p>
          </div>
        </div>
      ))}
      {footer}
    </div>
  );
}

function ReviewItem({ row, editing, focused, onFocusRow, handlers }: { row: ReviewRow; editing: boolean; focused: boolean; onFocusRow: () => void; handlers: RowHandlers }) {
  const { status, issues } = row;
  const def = shiftDef(row.code.value);
  const check = row.include && issues.length === 0 && [row.code, row.start, row.end, row.breakMinutes].some((f) => f.confidence === 'medium');
  const tone = !row.include ? 'excluded' : issues.length ? 'issue' : check ? 'warn' : 'ok';
  const showFields = row.include && (editing || issues.some((i) => !i.startsWith('Not on the new rota')) || row.code.confidence !== 'high');
  const notes = [row.code, row.start, row.end, row.breakMinutes].filter((f) => f.note && f.confidence !== 'high');
  const when = dateText(row);
  const changedFrom = status === 'changed' ? ' (replaces what’s in your calendar)' : '';
  return (
    <li className={`rv-row ${tone} ${focused ? 'focus' : ''}`} onClick={onFocusRow} onFocus={onFocusRow}>
      <div className="rv-main">
        <input type="checkbox" className="rv-check" checked={row.include} aria-label={`Include ${when}`} onChange={() => handlers.toggle(row.id)} />
        <div className="rv-date">
          <strong>{when}</strong>
          <span className="rv-status">
            {STATUS_TEXT[status]}
            <span className="sr-only">{changedFrom}</span>
          </span>
        </div>
        <div className="rv-shift">
          <strong>{def ? (def.kind === 'off' ? 'Off' : def.short) : 'Unreadable'}</strong>
          <span className="tnum">
            {def?.kind === 'shift' ? `${row.start.value === null ? '??:??' : minutesToHHMM(row.start.value)} – ${row.end.value === null ? '??:??' : minutesToHHMM(row.end.value)}` : def ? '–   –' : 'Choose the code'}
          </span>
        </div>
        <span className={`rv-icon ${tone}`} title={tone === 'ok' ? 'Looks right' : tone === 'warn' ? 'Check this' : tone === 'issue' ? 'Needs your answer' : 'Not imported'}>
          {tone === 'ok' ? <LuCheck aria-hidden="true" /> : tone === 'warn' ? <LuTriangleAlert aria-hidden="true" /> : tone === 'issue' ? <LuCircleAlert aria-hidden="true" /> : <LuMinus aria-hidden="true" />}
          <span className="sr-only">{tone === 'ok' ? 'Looks right' : tone === 'warn' ? 'Check this' : tone === 'issue' ? 'Needs your answer' : 'Not imported'}</span>
        </span>
      </div>
      {showFields ? (
        <div className="rv-fields">
          <label>
            <span>Shift</span>
            <CodeSelect row={row} onCode={(code) => handlers.code(row.id, code)} />
          </label>
          {def?.kind === 'shift' || def === undefined ? (
            <>
              <label>
                <span>Start</span>
                <TimeInput label="Start" field="start" row={row} onCommit={(t) => handlers.time(row, 'start', t)} />
              </label>
              <label>
                <span>End</span>
                <TimeInput label="End" field="end" row={row} onCommit={(t) => handlers.time(row, 'end', t)} />
              </label>
            </>
          ) : null}
        </div>
      ) : null}
      {row.include && status === 'cancelled' ? (
        <div className="rv-decision" role="group" aria-label={`Existing shift on ${when}`}>
          <span>Your calendar has a shift this day. Keep it or remove it?</span>
          <button type="button" aria-pressed={row.decision === 'keep'} onClick={() => handlers.decide(row.id, 'keep')}>
            Keep
          </button>
          <button type="button" aria-pressed={row.decision === 'remove'} onClick={() => handlers.decide(row.id, 'remove')}>
            Remove
          </button>
        </div>
      ) : null}
      {row.include && row.coversWork === 'already' ? (
        <div className="rv-decision">
          <span>Your calendar already counts this leave as replacing your shifts that day.</span>
        </div>
      ) : row.include && row.coversWork !== null ? (
        <div className="rv-decision" role="group" aria-label={`Does the leave on ${when} replace your shifts?`}>
          <span>Does this leave replace your shifts that day? Choose Yes only if you won’t work any shift then: Together Time counts the day as free. Otherwise your shifts there stay busy.</span>
          <button type="button" aria-pressed={row.coversWork === false} onClick={() => handlers.covers(row.id, false)}>
            No
          </button>
          <button type="button" aria-pressed={row.coversWork === true} onClick={() => handlers.covers(row.id, true)}>
            Yes
          </button>
        </div>
      ) : null}
      {row.include && (notes.length || issues.length) ? (
        <ul className="rv-notes">
          {notes.map((f, i) => (
            <li key={`n${i}`} className={f.confidence}>
              {f.note}
            </li>
          ))}
          {issues
            .filter((iss) => !(notes.some((n) => n.confidence === 'low') && iss !== 'Not on the new rota: choose keep or remove.'))
            .map((iss) => (
              <li key={iss} className="low">
                {iss}
              </li>
            ))}
        </ul>
      ) : null}
    </li>
  );
}
