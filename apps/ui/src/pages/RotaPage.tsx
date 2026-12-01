import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  LuCamera,
  LuCheck,
  LuCircleAlert,
  LuFileText,
  LuFolderOpen,
  LuImage,
  LuLock,
  LuMaximize2,
  LuMinimize2,
  LuScanLine,
  LuShieldCheck,
  LuSparkles,
  LuTriangleAlert,
  LuUndo2,
  LuUpload,
} from 'react-icons/lu';
import { useStore } from '../state/store';
import { dateKey, formatDayMonth, formatShortDate, minutesToHHMM, parseHHMM } from '../domain/dates';
import { randomUuid } from '../domain/ids';
import { deviceZone } from '../domain/zoned';
import { describeError } from '../model/errors';
import {
  CONFIDENCE_LABEL,
  planImport,
  recognitionFingerprint,
  rowIssues,
  rowStatus,
  sampleRecognition,
  type Confidence,
  type Recognition,
  type RotaRow,
  type RowStatus,
} from '../domain/rota';
import { canImportRota } from '../domain/permissions';
import type { CalendarId } from '../domain/types';
import { demoAnchor, MEMBERS, SHIFT_TEMPLATE, shiftDef, WORK_LOCATION } from '../data/demo';
import { calVars, OwnerDot } from '../components/ui';
import { SampleRotaImage } from './SampleRotaImage';

type Stage = 'upload' | 'processing' | 'review' | 'done';

interface Source {
  name: string;
  kind: 'sample' | 'image' | 'pdf';
  url?: string;
}

const MAX_BYTES = 25 * 1024 * 1024;
const STEPS = ['Straighten and crop the photo', 'Find your row and the date headers', 'Read shift codes against the key', 'Compare with your calendar'];

const STATUS_BADGE: Record<RowStatus, { label: string; cls: string }> = {
  new: { label: 'New', cls: 'accent' },
  changed: { label: 'Changed', cls: 'warn' },
  duplicate: { label: 'Already in calendar', cls: '' },
  cancelled: { label: 'Not on new rota', cls: 'danger' },
  off: { label: 'Rest day', cls: '' },
  leave: { label: 'Leave', cls: 'ok' },
};

export function RotaPage({ mobile }: { mobile?: boolean }) {
  const { state, dispatch, commands } = useStore();
  const [stage, setStage] = useState<Stage>('upload');
  const [source, setSource] = useState<Source | null>(null);
  const [step, setStep] = useState(0);
  const [recognition, setRecognition] = useState<Recognition | null>(null);
  const [focusRow, setFocusRow] = useState<string | null>(null);
  const [enlarged, setEnlarged] = useState(false);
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
  const me = MEMBERS[state.currentUser];

  // Release any local image when leaving the flow (privacy default: originals are not kept).
  useEffect(() => () => {
    if (source?.url) URL.revokeObjectURL(source.url);
  }, [source]);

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
      setStage('review');
      return;
    }
    const t = setTimeout(() => setStep((s) => s + 1), 420);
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
    setStage('upload');
  };

  const updateRow = (id: string, patch: (r: RotaRow) => RotaRow) =>
    setRecognition((rec) => (rec ? { ...rec, rows: rec.rows.map((r) => (r.id === id ? patch(r) : r)) } : rec));

  const analysed = useMemo(
    () =>
      recognition?.rows.map((row) => {
        const status = rowStatus(row, state.events, destinationId);
        return { row, status, issues: rowIssues(row, status) };
      }) ?? [],
    [recognition, state.events, destinationId],
  );
  const issueCount = analysed.reduce((n, a) => n + a.issues.length, 0);
  const counts = analysed.reduce(
    (acc, a) => {
      if (!a.row.include) return acc;
      acc[a.status] = (acc[a.status] ?? 0) + 1;
      return acc;
    },
    {} as Partial<Record<RowStatus, number>>,
  );
  const checks = analysed.filter((a) => a.row.include && [a.row.code, a.row.start, a.row.end, a.row.breakMinutes].some((f) => f.confidence === 'medium')).length;
  const changeCount = (counts.new ?? 0) + (counts.changed ?? 0) + (counts.leave ?? 0) + analysed.filter((a) => a.status === 'cancelled' && a.row.decision === 'remove').length;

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

  const header = (
    <div className="page-header">
      <div>
        <h1 className="page-title">Scan Rota</h1>
        <p className="page-sub">
          Turn a photo, screenshot or PDF of your rota into shifts. You check everything before anything is saved, and imports only go into your own work calendar.
        </p>
      </div>
      {stage !== 'upload' ? (
        <button type="button" className="btn" onClick={reset}>
          Start again
        </button>
      ) : null}
    </div>
  );

  const destinationCard = (
    <section className="card" aria-labelledby="dest-title">
      <div className="card-head">
        <h2 className="card-title" id="dest-title">
          <LuShieldCheck aria-hidden="true" />
          Import details
        </h2>
      </div>
      <div className="card-body" style={{ display: 'grid', gap: '0.9rem' }}>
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
          <div>
            <div className="up-label">Recent imports</div>
            {state.imports.slice(0, 3).map((b) => (
              <div key={b.id} className="access-row" style={{ padding: '0.3rem 0' }}>
                <span className="who">
                  {b.addedCount} shifts · {state.calendars[b.calendarId].name}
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

  if (stage === 'upload') {
    return (
      <div className="page">
        {header}
        <div className="page-pad">
          <div className="rota-layout">
            <section className="card" style={{ padding: '1rem' }} aria-label="Upload a rota">
              <div
                className={`dropzone ${drag ? 'drag' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDrag(true);
                }}
                onDragLeave={() => setDrag(false)}
                onDrop={onDrop}
              >
                <div className="dropzone-icon" aria-hidden="true">
                  <LuScanLine />
                </div>
                <h2>{mobile ? 'Photograph your rota' : 'Drop your rota here'}</h2>
                <p className="muted" style={{ maxWidth: '30rem' }}>
                  {mobile
                    ? 'Lay it flat in good light and fill the frame. Screenshots and PDFs work too.'
                    : 'Drag in a photo, screenshot or PDF, paste a screenshot, or choose a file. On your phone you can take a photo directly.'}
                </p>
                <div className="formats" aria-label="Supported formats">
                  <span className="badge">Photo</span>
                  <span className="badge">Screenshot</span>
                  <span className="badge">PDF</span>
                  <span className="badge">CSV / XLSX later</span>
                </div>
                <div className="dropzone-actions">
                  <button type="button" className={`btn ${mobile ? 'btn-primary btn-lg' : ''}`} onClick={() => cameraRef.current?.click()}>
                    <LuCamera aria-hidden="true" />
                    Take photo
                  </button>
                  <button type="button" className={`btn ${mobile ? 'btn-lg' : 'btn-primary'}`} onClick={() => fileRef.current?.click()}>
                    <LuFolderOpen aria-hidden="true" />
                    {mobile ? 'Choose from library' : 'Choose file'}
                  </button>
                </div>
                <button type="button" className="link-btn" onClick={() => begin({ name: 'Synthetic sample rota', kind: 'sample' })} disabled={!allowed}>
                  <LuSparkles aria-hidden="true" />
                  Try the synthetic sample rota
                </button>
                <input ref={fileRef} type="file" accept="image/*,application/pdf" hidden onChange={onInput} aria-label="Choose a rota file" />
                <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={onInput} aria-label="Take a photo of your rota" />
              </div>
              {error ? (
                <p className="error-text" role="alert" style={{ marginTop: '0.75rem' }}>
                  <LuCircleAlert aria-hidden="true" style={{ verticalAlign: '-2px' }} /> {error}
                </p>
              ) : null}
            </section>
            {destinationCard}
          </div>
        </div>
      </div>
    );
  }

  if (stage === 'processing') {
    return (
      <div className="page">
        {header}
        <div className="page-pad">
          <div className="rota-layout">
            <section className="card" aria-labelledby="proc-title" aria-busy="true">
              <div className="card-head">
                <h2 className="card-title" id="proc-title">
                  <LuScanLine aria-hidden="true" />
                  Reading {source?.kind === 'sample' ? 'the sample rota' : `“${source?.name}”`}
                </h2>
              </div>
              <div className="card-body" style={{ display: 'grid', gap: '1rem' }}>
                <ol className="steps" aria-live="polite">
                  {STEPS.map((label, i) => (
                    <li key={label} className={i < step ? 'done' : i === step ? 'active' : ''}>
                      <span className="dot">{i < step ? <LuCheck aria-hidden="true" /> : null}</span>
                      {label}
                    </li>
                  ))}
                </ol>
                <SourceThumb source={source} />
              </div>
            </section>
            {destinationCard}
          </div>
        </div>
      </div>
    );
  }

  if (stage === 'done' && result) {
    const batch = state.imports.find((b) => b.id === result.batchId);
    return (
      <div className="page">
        {header}
        <div className="page-pad">
          <section className="card" style={{ maxWidth: '40rem' }} aria-labelledby="done-title">
            <div className="card-head">
              <h2 className="card-title" id="done-title">
                <LuCheck aria-hidden="true" />
                {batch?.undone ? 'Import undone' : `Rota imported into ${destination.name}`}
              </h2>
            </div>
            <div className="card-body" style={{ display: 'grid', gap: '1rem' }}>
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
              <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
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
                    dispatch({ type: 'setView', view: 'week' });
                  }}
                >
                  View in calendar
                </button>
                <button type="button" className="btn btn-ghost" onClick={reset}>
                  Scan another
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>
    );
  }

  if (!recognition) return null;
  const focusIndex = focusRow ? recognition.rows.findIndex((r) => r.id === focusRow) : null;

  return (
    <div className="page">
      {header}
      <div className="page-pad" style={{ display: 'grid', gap: '1rem' }}>
        <div className="review-head" aria-label="Summary">
          <span className="badge">{recognition.rows.length} days found</span>
          <span className="badge accent">+{(counts.new ?? 0) + (counts.leave ?? 0)} new</span>
          <span className="badge warn">{counts.changed ?? 0} changed</span>
          <span className="badge danger">{counts.cancelled ?? 0} not on new rota</span>
          <span className="badge">{counts.duplicate ?? 0} already in calendar</span>
          {issueCount > 0 ? (
            <span className="badge danger">
              <LuCircleAlert aria-hidden="true" />
              {issueCount} need{issueCount === 1 ? 's' : ''} your answer
            </span>
          ) : (
            <span className="badge ok">
              <LuCheck aria-hidden="true" />
              Ready to import
            </span>
          )}
          {checks > 0 ? <span className="badge warn">{checks} worth checking</span> : null}
        </div>

        <div className={`review-layout ${enlarged ? 'enlarged' : ''}`}>
          <section className="card" aria-labelledby="src-title">
            <div className="card-head">
              <h2 className="card-title" id="src-title">
                <LuImage aria-hidden="true" />
                Source evidence
              </h2>
              {!mobile ? (
                <button type="button" className="btn btn-sm btn-ghost" aria-pressed={enlarged} onClick={() => setEnlarged((v) => !v)}>
                  {enlarged ? <LuMinimize2 aria-hidden="true" /> : <LuMaximize2 aria-hidden="true" />}
                  {enlarged ? 'Smaller' : 'Enlarge'}
                </button>
              ) : null}
            </div>
            <div className="card-body" style={{ display: 'grid', gap: '0.9rem' }}>
              {source?.kind === 'sample' || !source ? (
                <div className="source-preview">
                  <SampleRotaImage
                    dates={recognition.rows.map((r) => r.date)}
                    codes={recognition.rows.map((r) => r.source)}
                    personLabel={`${me.name.toUpperCase()} R.`}
                    focusColumn={focusIndex !== null && focusIndex >= 0 ? focusIndex : null}
                  />
                </div>
              ) : (
                <SourceThumb source={source} />
              )}
              <div className="source-caption">
                <LuShieldCheck aria-hidden="true" />
                Stays on this device. Select a row to highlight its column.
              </div>
              <dl className="kv">
                <dt>Your row</dt>
                <dd>
                  {recognition.personRow.value}
                  <ConfidenceBadge c={recognition.personRow.confidence} />
                </dd>
                <dt>Dates</dt>
                <dd>
                  {formatDayMonth(recognition.dateRange.start)} – {formatDayMonth(recognition.dateRange.end)} {recognition.dateRange.end.getFullYear()}
                  <ConfidenceBadge c={recognition.dateRange.confidence} />
                </dd>
                <dt>Key found</dt>
                <dd>E · L · N · LD · OFF · AL</dd>
                <dt>Saving to</dt>
                <dd style={calVars(destinationId)}>
                  <OwnerDot cal={destination} /> {destination.name}
                </dd>
              </dl>
            </div>
          </section>

          <section className="card" aria-labelledby="rows-title" style={{ minWidth: 0 }}>
            <div className="card-head">
              <h2 className="card-title" id="rows-title">
                <LuFileText aria-hidden="true" />
                Review shifts
              </h2>
              <span className="muted" style={{ fontSize: '0.8125rem' }}>
                Nothing is saved until you import
              </span>
            </div>
            {mobile ? (
              <div className="card-body rv-cards">
                {analysed.map(({ row, status, issues }) => (
                  <ReviewCard key={row.id} row={row} status={status} issues={issues} onChange={(p) => updateRow(row.id, p)} />
                ))}
              </div>
            ) : (
              <div style={{ overflowX: 'auto', maxHeight: '34rem', overflowY: 'auto' }}>
                <table className="review-table">
                  <thead>
                    <tr>
                      <th scope="col">
                        <span className="sr-only">Include</span>
                      </th>
                      <th scope="col">Date</th>
                      <th scope="col">Code</th>
                      <th scope="col">Start</th>
                      <th scope="col">End</th>
                      <th scope="col">Break</th>
                      <th scope="col">Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {analysed.map(({ row, status, issues }) => (
                      <ReviewTableRow
                        key={row.id}
                        row={row}
                        status={status}
                        issues={issues}
                        focused={focusRow === row.id}
                        onFocusRow={() => setFocusRow(row.id)}
                        onChange={(p) => updateRow(row.id, p)}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="review-foot">
              <div className="grow" role="status">
                {importError ? (
                  <span className="error-text" role="alert">
                    {importError}
                  </span>
                ) : issueCount > 0 ? (
                  <span className="error-text">
                    Answer {issueCount} question{issueCount === 1 ? '' : 's'} marked in red to continue.
                  </span>
                ) : (
                  <span className="muted">
                    {changeCount} change{changeCount === 1 ? '' : 's'} will be made to {destination.name}. Shifts missing from the new rota are only removed if you choose to.
                  </span>
                )}
              </div>
              <button type="button" className="btn" onClick={reset}>
                Discard
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={issueCount > 0 || !allowed || changeCount === 0 || importing}
                aria-busy={importing}
                onClick={() => void doImport()}
              >
                <LuUpload aria-hidden="true" />
                Import {changeCount} to {destination.name}
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function SourceThumb({ source }: { source: Source | null }) {
  const { state } = useStore();
  if (!source) return null;
  if (source.kind === 'sample') {
    const rec = sampleRecognition(demoAnchor(state.now), state.currentUser, MEMBERS[state.currentUser].name, '', true);
    return (
      <div className="source-preview">
        <SampleRotaImage
          dates={rec.rows.map((r) => r.date)}
          codes={rec.rows.map((r) => r.source)}
          personLabel={`${MEMBERS[state.currentUser].name.toUpperCase()} R.`}
          focusColumn={null}
        />
      </div>
    );
  }
  if (source.kind === 'image' && source.url) {
    return (
      <div className="source-preview" style={{ background: 'var(--sunken)' }}>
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

function ConfidenceBadge({ c }: { c: Confidence }) {
  const cls = c === 'high' ? 'ok' : c === 'medium' ? 'warn' : 'danger';
  return <span className={`badge ${cls}`}>{CONFIDENCE_LABEL[c]}</span>;
}

interface RowProps {
  row: RotaRow;
  status: RowStatus;
  issues: string[];
  onChange: (patch: (r: RotaRow) => RotaRow) => void;
}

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
  return (r: RotaRow): RotaRow => ({ ...r, [field]: { value: parseHHMM(value), confidence: parseHHMM(value) === null ? 'low' : 'high' } });
}

function TimeInput({ label, field, row, onChange }: { label: string; field: 'start' | 'end'; row: RotaRow; onChange: RowProps['onChange'] }) {
  const f = row[field];
  const [text, setText] = useState(f.value === null ? '' : minutesToHHMM(f.value));
  useEffect(() => setText(f.value === null ? '' : minutesToHHMM(f.value)), [f.value]);
  const def = shiftDef(row.code.value);
  if (def && def.kind !== 'shift') return <span className="muted">–</span>;
  return (
    <input
      className="mini-input"
      inputMode="numeric"
      placeholder="HH:MM"
      aria-label={`${label} for ${formatShortDate(row.date)}`}
      data-conf={f.confidence}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => onChange(setTime(field, text))}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onChange(setTime(field, text));
      }}
    />
  );
}

function CodeSelect({ row, onChange }: { row: RotaRow; onChange: RowProps['onChange'] }) {
  return (
    <select
      className="mini-select"
      aria-label={`Shift code for ${formatShortDate(row.date)}`}
      data-conf={row.code.confidence}
      value={row.code.value ?? ''}
      onChange={(e) => onChange(setCode(e.target.value))}
    >
      {row.code.value === null ? <option value="">?</option> : null}
      {SHIFT_TEMPLATE.codes.map((c) => (
        <option key={c.code} value={c.code}>
          {c.code}
        </option>
      ))}
    </select>
  );
}

function Notes({ row, issues }: { row: RotaRow; issues: string[] }) {
  const notes = [row.code, row.start, row.end, row.breakMinutes].filter((f) => f.note && f.confidence !== 'high');
  if (notes.length === 0 && issues.length === 0) return null;
  return (
    <>
      {notes.map((f, i) => (
        <div key={i} className={`row-note ${f.confidence}`}>
          {f.confidence === 'low' ? <LuCircleAlert aria-hidden="true" /> : <LuTriangleAlert aria-hidden="true" />}
          {f.note}
        </div>
      ))}
      {(notes.some((n) => n.confidence === 'low') ? [] : issues).map((iss) => (
          <div key={iss} className="row-note low">
            <LuCircleAlert aria-hidden="true" />
            {iss}
          </div>
        ))}
    </>
  );
}

function ResultCell({ row, status, onChange }: { row: RotaRow; status: RowStatus; onChange: RowProps['onChange'] }) {
  const b = STATUS_BADGE[status];
  return (
    <div style={{ display: 'grid', gap: '0.35rem', justifyItems: 'start' }}>
      <span className={`badge ${b.cls}`}>{b.label}</span>
      {status === 'cancelled' ? (
        <div className="decision" role="group" aria-label={`Existing shift on ${formatShortDate(row.date)}`}>
          <button type="button" aria-pressed={row.decision === 'keep'} onClick={() => onChange((r) => ({ ...r, decision: 'keep' }))}>
            Keep
          </button>
          <button type="button" aria-pressed={row.decision === 'remove'} onClick={() => onChange((r) => ({ ...r, decision: 'remove' }))}>
            Remove
          </button>
        </div>
      ) : null}
    </div>
  );
}

function ReviewTableRow({ row, status, issues, focused, onFocusRow, onChange }: RowProps & { focused: boolean; onFocusRow: () => void }) {
  const hasCheck = [row.code, row.start, row.end, row.breakMinutes].some((f) => f.confidence === 'medium');
  const cls = [focused ? 'focus' : '', row.include ? '' : 'excluded', issues.length ? 'has-issue' : hasCheck ? 'has-check' : ''].join(' ');
  const def = shiftDef(row.code.value);
  const hasNotes = issues.length > 0 || [row.code, row.start, row.end, row.breakMinutes].some((f) => f.note && f.confidence !== 'high');
  return (
    <>
    <tr className={cls} onFocus={onFocusRow} onClick={onFocusRow}>
      <td>
        <input
          type="checkbox"
          checked={row.include}
          aria-label={`Include ${formatShortDate(row.date)}`}
          onChange={() => onChange((r) => ({ ...r, include: !r.include }))}
          style={{ width: '1.05rem', height: '1.05rem', accentColor: 'var(--accent)' }}
        />
      </td>
      <td className="cell-date">{formatShortDate(row.date)}</td>
      <td>
        <CodeSelect row={row} onChange={onChange} />
      </td>
      <td>
        <TimeInput label="Start" field="start" row={row} onChange={onChange} />
      </td>
      <td>
        <TimeInput label="End" field="end" row={row} onChange={onChange} />
        {def?.kind === 'shift' && row.start.value !== null && row.end.value !== null && row.end.value < row.start.value ? (
          <div className="muted" style={{ fontSize: '0.6875rem' }}>
            next day
          </div>
        ) : null}
      </td>
      <td>
        {def?.kind === 'shift' ? (
          <input
            className="mini-input break"
            inputMode="numeric"
            aria-label={`Break minutes for ${formatShortDate(row.date)}`}
            data-conf={row.breakMinutes.confidence}
            value={row.breakMinutes.value ?? ''}
            onChange={(e) =>
              onChange((r) => ({ ...r, breakMinutes: { value: e.target.value === '' ? null : Math.max(0, Math.min(240, Number(e.target.value) || 0)), confidence: 'high' } }))
            }
          />
        ) : (
          <span className="muted">–</span>
        )}
      </td>
      <td>
        <ResultCell row={row} status={status} onChange={onChange} />
      </td>
    </tr>
    {hasNotes ? (
      <tr className={`note-row ${cls}`} onClick={onFocusRow}>
        <td />
        <td colSpan={6}>
          <Notes row={row} issues={issues} />
        </td>
      </tr>
    ) : null}
    </>
  );
}

function ReviewCard({ row, status, issues, onChange }: RowProps) {
  const hasCheck = [row.code, row.start, row.end, row.breakMinutes].some((f) => f.confidence === 'medium');
  const def = shiftDef(row.code.value);
  return (
    <div className={`rv-card ${issues.length ? 'has-issue' : hasCheck ? 'has-check' : ''}`} style={{ opacity: row.include ? 1 : 0.55 }}>
      <div className="rv-card-head">
        <label className="inline-check">
          <input
            type="checkbox"
            checked={row.include}
            onChange={() => onChange((r) => ({ ...r, include: !r.include }))}
            style={{ width: '1.2rem', height: '1.2rem', accentColor: 'var(--accent)' }}
          />
          <span className="tnum">{formatShortDate(row.date)}</span>
        </label>
        <span className={`badge ${STATUS_BADGE[status].cls}`}>{STATUS_BADGE[status].label}</span>
      </div>
      <div className="rv-fields">
        <label>
          Code
          <CodeSelect row={row} onChange={onChange} />
        </label>
        {def?.kind === 'shift' || def === undefined ? (
          <>
            <label>
              Start
              <TimeInput label="Start" field="start" row={row} onChange={onChange} />
            </label>
            <label>
              End
              <TimeInput label="End" field="end" row={row} onChange={onChange} />
            </label>
          </>
        ) : (
          <span className="muted" style={{ alignSelf: 'center' }}>
            {def.title}
          </span>
        )}
      </div>
      <Notes row={row} issues={issues} />
      {status === 'cancelled' ? <ResultCell row={row} status={status} onChange={onChange} /> : null}
    </div>
  );
}
