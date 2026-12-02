// Reading a rota on this device (ISS-028, UI side; ADR-014 conditionally approved).
//
// The OCR engine comes from the platform (PlatformServices.ocrEngine or
// registerOcrEngine): the PWA and desktop shells provide a lazily loading WebAssembly
// Tesseract worker, the mobile shells Apple Vision / ML Kit. Everything runs on the
// device; nothing is uploaded.
//
// What the UI adds around @synclife/rota-import for a real engine:
//  * cancel (the user's AbortSignal reaches photo preparation and the engine, and the UI
//    stops waiting at once, even if an engine ignores the signal);
//  * photo preparation off the page's thread where the shell ships the OCR worker (ISS-050),
//    else on the page in short steps;
//  * an overall time-out;
//  * typed failures, so each gets a plain message: no engine, cancelled, timed out, too
//    large, unreadable image, engine failed to load, engine failed while reading;
//  * phases for the progress list (checking -> recognising -> interpreting).
// Each read uses its own adapter instance, so a cancelled read that is still finishing
// in the background can never report into the next one.
import { err } from '@synclife/contracts';
import type { ContractError, DraftBatch, Instant, OcrFailureReason, Result, RotaInput, RotaTemplate } from '@synclife/contracts';
import { checkImageHeader, createRotaAdapter, imageDimensions, MAX_IMAGE_BYTES, sniffImageType } from '@synclife/rota-import';
import type { ImageDecoder, ImagePreparer, OcrEngine, RotaImportAdapter } from '@synclife/rota-import';

export type ReadPhase = 'checking' | 'recognising' | 'interpreting';

export type ReadProblem =
  /** This device has no on-device text recognition (the current honest copy). */
  | 'no-engine'
  | 'cancelled'
  | 'timeout'
  /** Over 25 MB, or more pixels than the pipeline accepts. */
  | 'too-large'
  /** Too few pixels to hold a rota (OcrFailureReason image_too_small). */
  | 'too-small'
  /** Not a PNG, JPEG, WebP or TIFF image (OcrFailureReason unsupported_type). */
  | 'unsupported-type'
  /** Not an image this device can decode, too small, or the engine could not read it. */
  | 'unreadable'
  /** The engine could not start (assets missing, blocked, or failed to compile). */
  | 'engine-unavailable'
  /** The engine started but failed while reading. */
  | 'engine-failed'
  | 'pdf-unsupported'
  /** Anything else the pipeline refused (message from rota-import, no document content). */
  | 'not-read';

export type ReadOutcome = { ok: true; batch: DraftBatch } | { ok: false; problem: ReadProblem; message: string };

export interface ReadOptions {
  /** The user's Cancel. */
  signal?: AbortSignal;
  /** Overall limit for one read, including the engine's first load. Default READ_TIMEOUT_MS. */
  timeoutMs?: number;
  onPhase?: (phase: ReadPhase) => void;
}

export interface RotaReader {
  /** Name of the on-device engine, or null when photos cannot be read here. */
  readonly engineName: string | null;
  read(input: RotaInput, template: RotaTemplate, ctx: { calendarId: string; now: Instant }, options?: ReadOptions): Promise<ReadOutcome>;
}

/** Two minutes: the first read also loads about 7 MB of recognition data on the PWA and desktop. */
export const READ_TIMEOUT_MS = 120_000;

/** Contract v0.3 OcrFailureReason (ui-008), used as it is. */
const OCR_REASONS: Record<OcrFailureReason, ReadProblem> = {
  engine_unavailable: 'engine-unavailable',
  engine_failed: 'engine-failed',
  timeout: 'timeout',
  cancelled: 'cancelled',
  unreadable_image: 'unreadable',
  image_too_large: 'too-large',
  image_too_small: 'too-small',
  unsupported_type: 'unsupported-type',
};

/** The problem an OcrFailureReason names, or undefined for none (or an unknown reason). */
export function problemFromOcrReason(reason: string | undefined): ReadProblem | undefined {
  return reason && Object.hasOwn(OCR_REASONS, reason) ? OCR_REASONS[reason as OcrFailureReason] : undefined;
}

/** An engine failure from its OcrFailureReason (contract v0.3); without one, from the code alone (never the message). */
function engineProblem(error: ContractError): ReadProblem {
  return problemFromOcrReason(error.reason) ?? (error.code === 'invalid' ? 'unreadable' : 'engine-failed');
}

/** Checks an image before any decoding or recognition: size, real type and declared dimensions. */
export function checkImage(bytes: Uint8Array): { ok: true } | { ok: false; problem: 'too-large' | 'too-small' | 'unsupported-type' | 'unreadable' } {
  if (bytes.length > MAX_IMAGE_BYTES) return { ok: false, problem: 'too-large' };
  const type = sniffImageType(bytes);
  if (!type) return { ok: false, problem: 'unsupported-type' };
  const header = checkImageHeader(bytes, type);
  if (header.ok) return { ok: true };
  const dims = imageDimensions(bytes, type);
  if (!dims) return { ok: false, problem: 'unreadable' };
  return { ok: false, problem: dims.width < 8 || dims.height < 8 ? 'too-small' : 'too-large' };
}

export interface RotaReaderOptions {
  /** Prepares photos on the page in short steps (the fallback). */
  imageDecoder?: ImageDecoder | null;
  /** Prepares photos off the page's thread (ISS-050; services/rota.ts platformImagePreparer). Preferred when given. */
  imagePreparer?: ImagePreparer | null;
  newId?: () => string;
}

export function createRotaReader(engine: OcrEngine | null, shared: RotaImportAdapter, options: RotaReaderOptions = {}): RotaReader {
  return {
    engineName: engine?.name ?? null,
    async read(input, template, ctx, opts = {}) {
      const fail = (problem: ReadProblem, message = ''): ReadOutcome => ({ ok: false, problem, message });
      const onPhase = opts.onPhase ?? (() => {});
      if (opts.signal?.aborted) return fail('cancelled');
      onPhase('checking');
      if (input.kind === 'image') {
        if (!engine) return fail('no-engine');
        const checked = checkImage(input.bytes);
        if (!checked.ok) return fail(checked.problem);
      }

      const run = new AbortController();
      let stopped: 'cancelled' | 'timeout' | null = null;
      let stopWaiting: () => void = () => {};
      const aborted = new Promise<null>((resolve) => (stopWaiting = () => resolve(null)));
      const stop = (why: 'cancelled' | 'timeout') => {
        if (run.signal.aborted) return;
        stopped = why;
        run.abort();
        stopWaiting();
      };
      const onCancel = () => stop('cancelled');
      opts.signal?.addEventListener('abort', onCancel, { once: true });
      const timer = setTimeout(() => stop('timeout'), opts.timeoutMs ?? READ_TIMEOUT_MS);

      let reported: ReadProblem | null = null;
      const controlled: OcrEngine | null = engine
        ? {
            name: engine.name,
            ...(engine.acceptsPixels !== undefined ? { acceptsPixels: engine.acceptsPixels } : {}),
            async recognize(image, o = {}) {
              if (run.signal.aborted) return err('unknown', 'Reading stopped.');
              onPhase('recognising');
              let r: Result<import('@synclife/contracts').OcrDocument> | null;
              try {
                // The engine gets the run's signal; the race returns at once even if it ignores the signal.
                r = await Promise.race([engine.recognize(image, { ...o, signal: run.signal }), aborted]);
              } catch {
                reported = 'engine-failed';
                return err('unknown', 'Text recognition failed.');
              }
              if (r === null) return err('unknown', 'Reading stopped.');
              if (!r.ok) reported = engineProblem(r.error);
              else onPhase('interpreting');
              return r;
            },
          }
        : null;
      const adapter = createRotaAdapter({
        ...(controlled ? { ocrEngine: controlled } : {}),
        ...(controlled && options.imagePreparer ? { imagePreparer: options.imagePreparer } : {}),
        ...(controlled && options.imageDecoder ? { imageDecoder: options.imageDecoder } : {}),
        ...(options.newId ? { newId: options.newId } : {}),
      });
      if (input.kind !== 'image') onPhase('interpreting');
      let result: Result<DraftBatch> | null;
      try {
        // The run's signal reaches photo preparation too: a worker preparing the photo is terminated at once.
        result = await Promise.race([adapter.extract(input, template, ctx, { signal: run.signal }), aborted]);
      } catch {
        result = err('unknown', 'The rota could not be read.');
      } finally {
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onCancel);
      }
      if (stopped) return fail(stopped);
      if (!result) return fail('cancelled');
      if (!result.ok) {
        if (reported) return fail(reported, result.error.message);
        const typed = problemFromOcrReason(result.error.reason);
        if (typed) return fail(typed, result.error.message);
        if (input.kind === 'pdf') return fail('pdf-unsupported', result.error.message);
        if (input.kind === 'image' && result.error.code === 'invalid') return fail('unreadable', result.error.message);
        return fail('not-read', result.error.message);
      }
      // compare() and reviseDraft() on the shared adapter need the template of this batch.
      shared.registerTemplate(template);
      return { ok: true, batch: result.value };
    },
  };
}

/** Plain-language message for a read that failed (no document content is quoted). */
export function readProblemText(problem: ReadProblem, name: string, timeoutMs = READ_TIMEOUT_MS, detail = ''): string {
  switch (problem) {
    case 'no-engine':
      return 'This device can’t read rota photos yet: on-device text recognition isn’t available in this version. Try the sample rota to see how the review works.';
    case 'cancelled':
      return 'Reading stopped. Nothing was saved.';
    case 'timeout': {
      const limit = timeoutMs >= 60_000 && timeoutMs % 60_000 === 0 ? `${timeoutMs / 60_000} minute${timeoutMs === 60_000 ? '' : 's'}` : `${Math.round(timeoutMs / 1000)} seconds`;
      return `Reading “${name}” took longer than ${limit}, so it was stopped. Nothing was saved. Try a closer, sharper photo of just the rota, or try again.`;
    }
    case 'too-large':
      return `“${name}” is too large to read on this device (over 25 MB or 50 megapixels). Try a screenshot or a smaller photo.`;
    case 'unreadable':
      return `“${name}” couldn’t be read. Try a clear photo or screenshot of the rota (PNG, JPEG, WebP or TIFF).`;
    case 'too-small':
      return `“${name}” is too small to read. Try a larger photo or screenshot of the rota.`;
    case 'unsupported-type':
      return `“${name}” isn’t an image this device can read. Use a PNG, JPEG, WebP or TIFF photo or screenshot of the rota.`;
    case 'engine-unavailable':
      return 'Text recognition couldn’t start on this device, so the photo wasn’t read. Nothing was uploaded. Try again, or try the sample rota.';
    case 'engine-failed':
      return 'Text recognition stopped with an error, so the photo wasn’t read. Nothing was uploaded. Try again.';
    case 'pdf-unsupported':
      return 'PDF rotas can’t be read yet. Take a screenshot or photo of the rota instead.';
    case 'not-read':
      return `The rota couldn’t be read.${detail ? ` ${detail}` : ''}`;
  }
}
