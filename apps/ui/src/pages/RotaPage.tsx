// Rota Import (mockup: mobile "Import Rota" camera viewfinder and "Review Shifts").
// Recognition is SIMULATED in the prototype: files are never read; every upload
// shows the signed-in user's synthetic sample result so the review can be judged.
// Review rules: unknown fields are never invented, unresolved required fields block
// import, shifts missing from the new rota are only removed by explicit choice, the
// import is one atomic batch with one-step undo, and it only targets your own work
// calendar.
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent, type ReactNode } from 'react';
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
import { useStore } from '../state/store';
import { dateKey, formatShortDate, minutesToHHMM, parseHHMM } from '../domain/dates';
import { randomUuid } from '../domain/ids';
import { deviceZone } from '../domain/zoned';
import { describeError } from '../model/errors';
import { planImport, recognitionFingerprint, rowIssues, rowStatus, sampleRecognition, uncertainTime, type Recognition, type RotaRow, type RowStatus } from '../domain/rota';
import { canImportRota } from '../domain/permissions';
import type { CalendarId } from '../domain/types';
import { demoAnchor, SHIFT_TEMPLATE, shiftDef, WORK_LOCATION } from '../data/demo';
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

const MAX_BYTES = 25 * 1024 * 1024;
const STEPS = ['Straighten and crop the photo', 'Find your row and the date headers', 'Read shift codes against the key', 'Compare with your calendar'];

const STATUS_TEXT: Record<RowStatus, string> = {
  new: 'New',
  changed: 'Changed',
  duplicate: 'Already added',
  cancelled: 'Not on new rota',
  off: 'Rest day',
  leave: 'Leave',
};

type Analysed = { row: RotaRow; status: RowStatus; issues: string[] };

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

export function RotaPage({ mobile }: { mobile?: boolean }) {
  const { state, dispatch, commands } = useStore();
  const [stage, setStage] = useState<Stage>('upload');
  const [source, setSource] = useState<Source | null>(null);
  const [step, setStep] = useState(0);
  const [recognition, setRecognition] = useState<Recognition | null>(null);
  const [focusRow, setFocusRow] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [result, setResult] = useState<{ batchId: string; counts: ReturnType<typeof planImport>['counts'] } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);

  const destinationId = `${state.currentUser}-work` as CalendarId;
  const destination = state.calendars[destinationId];
  const allowed = canImportRota(destination, state.currentUser);
  const me = state.household.members[state.currentUser];
  const preview = useMemo(() => sampleRecognition(demoAnchor(state.now), state.currentUser, me.name, '', true), [state.now, state.currentUser, me.name]);

  // Release any local image when leaving the flow (privacy default: originals are not kept).
  useEffect(
    () => () => {
      if (source?.url) URL.revokeObjectURL(source.url);
    },
    [source],
  );

  // Switching demo user restarts the flow so the destination is always the user's own calendar.
  useEffect(() => {
    setStage('upload');
    setRecognition(null);
    setResult(null);
  }, [state.currentUser]);

  // Simulated processing steps.
  useEffect(() => {
    if (stage !== 'processing') return;
    if (step >= STEPS.length) {
      setRecognition(sampleRecognition(demoAnchor(state.now), state.currentUser, me.name, source?.name ?? 'sample', source?.kind === 'sample'));
      setEditing(false);
      setStage('review');
      return;
    }
    const t = setTimeout(() => setStep((s) => s + 1), 380);
    return () => clearTimeout(t);
  }, [stage, step, me.name, source, state.now, state.currentUser]);

  const begin = (src: Source) => {
    setError(null);
    setSource(src);
    setStep(0);
    setStage('processing');
  };

  const acceptFile = (file: File | undefined) => {
    if (!file) return;
    const isImage = file.type.startsWith('image/');
    const isPdf = file.type === 'application/pdf';
    if (!isImage && !isPdf) {
      setError(`“${file.name}” isn’t a photo, screenshot or PDF. Try a JPG, PNG, HEIC or PDF.`);
      return;
    }
    if (file.size > MAX_BYTES) {
      setError(`“${file.name}” is larger than 25 MB.`);
      return;
    }
    begin({ name: file.name, kind: isPdf ? 'pdf' : 'image', url: isImage ? URL.createObjectURL(file) : undefined });
  };

  const onInput = (e: ChangeEvent<HTMLInputElement>) => {
    acceptFile(e.target.files?.[0]);
    e.target.value = '';
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDrag(false);
    acceptFile(e.dataTransfer.files?.[0]);
  };

  useEffect(() => {
    if (stage !== 'upload') return;
    const onPaste = (e: ClipboardEvent) => {
      const item = [...(e.clipboardData?.files ?? [])][0];
      if (item) acceptFile(item);
    };
    addEventListener('paste', onPaste);
    return () => removeEventListener('paste', onPaste);
  });

  const reset = () => {
    if (source?.url) URL.revokeObjectURL(source.url);
    setSource(null);
    setRecognition(null);
    setResult(null);
    setImportError(null);
    setStage('upload');
  };

  const updateRow = (id: string, patch: (r: RotaRow) => RotaRow) =>
    setRecognition((rec) => (rec ? { ...rec, rows: rec.rows.map((r) => (r.id === id ? patch(r) : r)) } : rec));

  const analysed: Analysed[] = useMemo(
    () =>
      recognition?.rows.map((row) => {
        const status = rowStatus(row, state.events, destinationId);
        return { row, status, issues: rowIssues(row, status) };
      }) ?? [],
    [recognition, state.events, destinationId],
  );
  const issueCount = analysed.reduce((n, a) => n + a.issues.length, 0);
  const included = analysed.filter((a) => a.row.include);
  const count = (s: RowStatus) => included.filter((a) => a.status === s).length;
  const removing = included.filter((a) => a.status === 'cancelled' && a.row.decision === 'remove').length;
  const changeCount = count('new') + count('changed') + count('leave') + count('off') + removing;

  const doImport = async () => {
    if (!recognition || issueCount > 0 || !allowed || importing) return;
    const batchId = randomUuid();
    const plan = planImport(recognition, state.events, {
      calendarId: destinationId,
      calendarUuid: destination.contractId,
      batchId,
      sourceFingerprint: recognitionFingerprint(recognition),
      zone: deviceZone(),
      newId: randomUuid,
      location: WORK_LOCATION[state.currentUser],
    });
    setImporting(true);
    setImportError(null);
    // One atomic WriteBatch: everything is imported or nothing is.
    const r = await commands.applyImport({ plan, batchId, calendarId: destinationId, coverageUntil: dateKey(recognition.dateRange.end) });
    setImporting(false);
    if (!r.ok) {
      setImportError(describeError(r.error, 'import', state.household));
      return;
    }
    setResult({ batchId, counts: plan.counts });
    if (state.privacy.deleteRotaImages && source?.url) {
      URL.revokeObjectURL(source.url);
      setSource({ ...source, url: undefined });
    }
    setStage('done');
  };

  const sampleImage = (rec: Recognition, focus: number | null) =>
    rec.layout === 'week-table' ? (
      <RotaPhoto title={rec.title} rows={rec.rows} focusRow={focus} />
    ) : (
      <SampleRotaImage dates={rec.rows.map((r) => r.date)} codes={rec.rows.map((r) => r.source)} personLabel={`${me.name.toUpperCase()} R.`} focusColumn={focus} />
    );

  const fileInputs = (
    <>
      <input ref={fileRef} type="file" accept="image/*,application/pdf" hidden onChange={onInput} aria-label="Choose a rota file" />
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={onInput} aria-label="Take a photo of your rota" />
    </>
  );

  const errorLine = error ? (
    <p className="error-text rota-error" role="alert">
      <LuCircleAlert aria-hidden="true" /> {error}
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
          {preview.layout === 'week-table' ? <RotaPhoto title={preview.title} rows={preview.rows} focusRow={null} tall={mobile} /> : sampleImage(preview, null)}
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
          <button type="button" className="link-btn m-sample" onClick={() => begin({ name: 'Synthetic sample rota', kind: 'sample' })} disabled={!allowed}>
            <LuSparkles aria-hidden="true" />
            Try the sample rota
          </button>
          {errorLine}
          <div className="camera-controls">
            <button type="button" className="cam-btn" aria-label="Choose from library" onClick={() => fileRef.current?.click()}>
              <LuImage aria-hidden="true" />
            </button>
            <button type="button" className="shutter" aria-label="Take photo" onClick={() => cameraRef.current?.click()}>
              <span aria-hidden="true" />
            </button>
            <button type="button" className="cam-btn" aria-label="Flash (not available in the prototype)" disabled>
              <LuZap aria-hidden="true" />
            </button>
          </div>
          {fileInputs}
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
            <button type="button" className="btn btn-outline" onClick={() => cameraRef.current?.click()}>
              <LuCamera aria-hidden="true" />
              Take photo
            </button>
            <button type="button" className="btn btn-primary" onClick={() => fileRef.current?.click()}>
              <LuFolderOpen aria-hidden="true" />
              Choose file
            </button>
            <button type="button" className="link-btn" onClick={() => begin({ name: 'Synthetic sample rota', kind: 'sample' })} disabled={!allowed}>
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
          {fileInputs}
        </section>
        {details}
      </div>,
    );
  }

  // ---------------------------------------------------------------- Processing
  if (stage === 'processing') {
    return shell(
      mobile ? 'Import Rota' : 'Rota Import',
      <div className={mobile ? 'm-pad' : 'rota-layout'}>
        <section className="card" aria-labelledby="proc-title" aria-busy="true">
          <div className="card-head">
            <h2 className="card-title" id="proc-title">
              <LuScanLine aria-hidden="true" />
              Reading {source?.kind === 'sample' ? 'the sample rota' : `“${source?.name}”`}
            </h2>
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
            <SourceThumb source={source} image={sampleImage(preview, null)} />
          </div>
        </section>
        {mobile ? null : details}
      </div>,
      reset,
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
            {batch?.undone ? 'Import undone' : `Rota imported into ${destination.name}`}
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
            The whole import is one batch, so you can undo it in one step.
          </p>
          <div className="done-actions">
            {!batch?.undone ? (
              <button type="button" className="btn" onClick={() => void commands.undoImport(result.batchId)}>
                <LuUndo2 aria-hidden="true" />
                Undo import
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (recognition) dispatch({ type: 'setCursor', date: recognition.dateRange.start });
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

  if (!recognition) return null;
  const focusIndex = focusRow ? recognition.rows.findIndex((r) => r.id === focusRow) : -1;
  const uncertain = analysed.flatMap((a) => {
    const pct = uncertainTime(a.row);
    return pct === null ? [] : [{ row: a.row, pct }];
  });
  const shiftsFound = recognition.rows.length;

  const reviewSheet = (
    <ReviewSheet
      analysed={analysed}
      editing={editing}
      focusRow={focusRow}
      onFocusRow={setFocusRow}
      onChange={updateRow}
      uncertain={uncertain}
      footer={
        <>
          <div className="rv-summary" role="status">
            {importError ? (
              <span className="rv-error" role="alert">
                {importError}
              </span>
            ) : issueCount > 0 ? (
              <span className="rv-error">
                Answer {plural(issueCount, 'question')} marked in red to continue.
              </span>
            ) : (
              <span>
                {summaryText(count('new'), count('changed'), count('off'), count('leave'), removing, count('duplicate'))} Shifts missing from the new rota are only removed if you choose to.
              </span>
            )}
          </div>
          <div className="rv-actions">
            <button
              type="button"
              className="rv-secondary"
              aria-pressed={editing}
              onClick={() => {
                setEditing((v) => !v);
                const target = uncertain[0]?.row ?? recognition.rows[0];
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
      We found {plural(shiftsFound, 'shift')} in your rota.
      <br />
      Check the times below and confirm.
    </p>
  );

  if (mobile) {
    return (
      <div className="m-screen">
        <MobileTopBar title="Review Shifts" onBack={reset} backLabel="Back to Import Rota" />
        <div className="m-screen-body m-review">
          {intro}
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
          {source?.kind === 'sample' || !source ? <div className="source-preview">{sampleImage(recognition, focusIndex >= 0 ? focusIndex : null)}</div> : <SourceThumb source={source} image={null} />}
          <p className="hint">Select a row to highlight it on the rota.</p>
          <dl className="kv">
            <dt>Your row</dt>
            <dd>{recognition.personRow.value}</dd>
            <dt>Dates</dt>
            <dd>
              {formatShortDate(recognition.dateRange.start)} – {formatShortDate(recognition.dateRange.end)} {recognition.dateRange.end.getFullYear()}
            </dd>
            <dt>Saving to</dt>
            <dd style={calVars(destinationId)}>
              <OwnerDot cal={destination} /> {destination.name}
            </dd>
          </dl>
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

function summaryText(added: number, changed: number, off: number, leave: number, removed: number, duplicates: number): string {
  const parts: string[] = [];
  if (added) parts.push(`add ${plural(added, 'shift')}`);
  if (off) parts.push(`mark ${plural(off, 'rest day')}`);
  if (leave) parts.push(`add ${plural(leave, 'leave day')}`);
  if (changed) parts.push(`change ${plural(changed, 'shift')}`);
  if (removed) parts.push(`remove ${plural(removed, 'shift')}`);
  const lead = parts.length ? `This will ${parts.join(', ')}.` : 'Nothing will change.';
  return duplicates ? `${lead} ${plural(duplicates, 'shift is', 'shifts are')} already in your calendar.` : lead;
}

function ImportDetails({ destinationId }: { destinationId: CalendarId }) {
  const { state, commands } = useStore();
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
          <dd>On this device (simulated)</dd>
          <dt>Original image</dt>
          <dd>{state.privacy.deleteRotaImages ? 'Deleted after review' : 'Kept on this device'}</dd>
        </dl>
        <div className="notice" role="note">
          <LuSparkles aria-hidden="true" />
          <span>
            <strong>Prototype:</strong> recognition is simulated. Your file never leaves this browser and isn’t read; every upload shows the same synthetic result so the review screen can be judged.
          </span>
        </div>
        {state.imports.length > 0 ? (
          <div className="recent-imports">
            <h3>Recent imports</h3>
            {state.imports.slice(0, 3).map((b) => (
              <div key={b.id} className="recent-import">
                <span>
                  {plural(b.addedCount, 'entry', 'entries')} · {state.calendars[b.calendarId].name}
                  {b.undone ? ' · undone' : ''}
                </span>
                {!b.undone ? (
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
        Preview shows the synthetic sample result; this file is not read in the prototype.
      </span>
    </div>
  );
}

// ---------------------------------------------------------------- Review list (light surface, both themes)

function setCode(code: string) {
  return (r: RotaRow): RotaRow => {
    if (code === r.code.value) return r;
    const def = shiftDef(code);
    const isShift = def?.kind === 'shift';
    return {
      ...r,
      code: { value: code, confidence: 'high' },
      start: { value: isShift ? def!.start : null, confidence: 'high' },
      end: { value: isShift ? def!.end : null, confidence: 'high' },
      breakMinutes: { value: isShift ? def!.breakMinutes : null, confidence: 'high' },
      decision: null,
    };
  };
}

function setTime(field: 'start' | 'end', value: string) {
  return (r: RotaRow): RotaRow => {
    const v = parseHHMM(value);
    // Confirming or correcting one time resolves the uncertainty for the row's times.
    const other = field === 'start' ? 'end' : 'start';
    const otherField = r[other].confidence === 'medium' && v !== null ? { value: r[other].value, confidence: 'high' as const } : r[other];
    return { ...r, [field]: { value: v, confidence: v === null ? 'low' : 'high' }, [other]: otherField };
  };
}

function TimeInput({ label, field, row, onChange }: { label: string; field: 'start' | 'end'; row: RotaRow; onChange: (p: (r: RotaRow) => RotaRow) => void }) {
  const f = row[field];
  const [text, setText] = useState(f.value === null ? '' : minutesToHHMM(f.value));
  useEffect(() => setText(f.value === null ? '' : minutesToHHMM(f.value)), [f.value]);
  return (
    <input
      className="rv-input"
      inputMode="numeric"
      placeholder="HH:MM"
      aria-label={`${label} for ${formatShortDate(row.date)}`}
      data-conf={f.confidence}
      data-row={row.id}
      data-field={field}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => onChange(setTime(field, text))}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onChange(setTime(field, text));
      }}
    />
  );
}

function CodeSelect({ row, onChange }: { row: RotaRow; onChange: (p: (r: RotaRow) => RotaRow) => void }) {
  return (
    <select className="rv-select" aria-label={`Shift code for ${formatShortDate(row.date)}`} data-conf={row.code.confidence} value={row.code.value ?? ''} onChange={(e) => onChange(setCode(e.target.value))}>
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
  analysed,
  editing,
  focusRow,
  onFocusRow,
  onChange,
  uncertain,
  footer,
}: {
  analysed: Analysed[];
  editing: boolean;
  focusRow: string | null;
  onFocusRow: (id: string) => void;
  onChange: (id: string, p: (r: RotaRow) => RotaRow) => void;
  uncertain: { row: RotaRow; pct: number }[];
  footer: ReactNode;
}) {
  return (
    <div className="rv-sheet">
      <ul className="rv-list" aria-label="Shifts found">
        {analysed.map((a) => (
          <ReviewRow key={a.row.id} a={a} editing={editing} focused={focusRow === a.row.id} onFocusRow={() => onFocusRow(a.row.id)} onChange={(p) => onChange(a.row.id, p)} />
        ))}
      </ul>
      {uncertain.map(({ row, pct }) => (
        <div key={row.id} className="rv-uncertain" role="note">
          <LuTriangleAlert aria-hidden="true" />
          <div>
            <strong>Uncertain time</strong>
            <p>
              The time for {formatShortDate(row.date).replace(',', '')} may be incorrect ({pct}% confidence). Please check and adjust.
            </p>
          </div>
        </div>
      ))}
      {footer}
    </div>
  );
}

function ReviewRow({ a, editing, focused, onFocusRow, onChange }: { a: Analysed; editing: boolean; focused: boolean; onFocusRow: () => void; onChange: (p: (r: RotaRow) => RotaRow) => void }) {
  const { row, status, issues } = a;
  const def = shiftDef(row.code.value);
  const check = row.include && issues.length === 0 && [row.code, row.start, row.end, row.breakMinutes].some((f) => f.confidence === 'medium');
  const tone = !row.include ? 'excluded' : issues.length ? 'issue' : check ? 'warn' : 'ok';
  const showFields = row.include && (editing || issues.some((i) => !i.startsWith('Not on the new rota')) || row.code.confidence !== 'high');
  const notes = [row.code, row.start, row.end, row.breakMinutes].filter((f) => f.note && f.confidence !== 'high');
  const dateText = formatShortDate(row.date).replace(',', '');
  const changedFrom = status === 'changed' ? ' (replaces what’s in your calendar)' : '';
  return (
    <li className={`rv-row ${tone} ${focused ? 'focus' : ''}`} onClick={onFocusRow} onFocus={onFocusRow}>
      <div className="rv-main">
        <input
          type="checkbox"
          className="rv-check"
          checked={row.include}
          aria-label={`Include ${dateText}`}
          onChange={() => onChange((r) => ({ ...r, include: !r.include }))}
        />
        <div className="rv-date">
          <strong>{dateText}</strong>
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
            <CodeSelect row={row} onChange={onChange} />
          </label>
          {def?.kind === 'shift' || def === undefined ? (
            <>
              <label>
                <span>Start</span>
                <TimeInput label="Start" field="start" row={row} onChange={onChange} />
              </label>
              <label>
                <span>End</span>
                <TimeInput label="End" field="end" row={row} onChange={onChange} />
              </label>
            </>
          ) : null}
        </div>
      ) : null}
      {row.include && status === 'cancelled' ? (
        <div className="rv-decision" role="group" aria-label={`Existing shift on ${dateText}`}>
          <span>Your calendar has a shift this day. Keep it or remove it?</span>
          <button type="button" aria-pressed={row.decision === 'keep'} onClick={() => onChange((r) => ({ ...r, decision: 'keep' }))}>
            Keep
          </button>
          <button type="button" aria-pressed={row.decision === 'remove'} onClick={() => onChange((r) => ({ ...r, decision: 'remove' }))}>
            Remove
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
