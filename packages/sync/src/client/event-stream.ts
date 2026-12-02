// Realtime change notifications: Server-Sent Events read through fetch (so the
// token goes in the Authorization header, never in the URL as EventSource would
// need). Reconnects with backoff and resumes with Last-Event-ID (the cursor).
// Events carry no calendar data; they only tell the client to pull.
import { STREAM_PATH } from '../http/protocol';

export interface EventStreamOptions {
  baseUrl: string;
  fetch: typeof fetch;
  getToken: () => Promise<string | null>;
  isOnline: () => boolean;
  /** The server has changes after our position (also sent right after connecting). */
  onChange: () => void;
  /** Connected (or reconnected). */
  onOpen?: () => void;
  /** The session or the membership ended; the stream stops until started again. */
  onAuthEnded: (reason: string) => void;
  minRetryMs?: number;
  maxRetryMs?: number;
}

export interface EventStream {
  start(): void;
  stop(): void;
  readonly running: boolean;
  readonly connected: boolean;
}

export function createEventStream(options: EventStreamOptions): EventStream {
  const minRetry = options.minRetryMs ?? 1_000;
  const maxRetry = options.maxRetryMs ?? 30_000;
  let running = false;
  let connected = false;
  let generation = 0;
  let abort: AbortController | null = null;
  let wake: (() => void) | null = null;
  let lastEventId: string | null = null;

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        wake = null;
        resolve();
      }, ms);
      (t as { unref?: () => void }).unref?.();
      wake = () => {
        clearTimeout(t);
        wake = null;
        resolve();
      };
    });

  async function loop(gen: number): Promise<void> {
    let retry = minRetry;
    while (running && gen === generation) {
      if (!options.isOnline()) {
        await sleep(retry);
        continue;
      }
      const token = await options.getToken();
      if (!token) {
        running = false;
        break;
      }
      abort = new AbortController();
      try {
        const headers: Record<string, string> = { accept: 'text/event-stream', authorization: `Bearer ${token}` };
        if (lastEventId) headers['last-event-id'] = lastEventId;
        const res = await options.fetch(`${options.baseUrl}${STREAM_PATH}`, { headers, signal: abort.signal, cache: 'no-store', credentials: 'omit', redirect: 'error' });
        if (res.status === 401 || res.status === 403) {
          const body = (await res.json().catch(() => null)) as { error?: { reason?: string } } | null;
          if (gen === generation) {
            running = false;
            options.onAuthEnded(body?.error?.reason ?? 'invalid_token');
          }
          break;
        }
        if (!res.ok || !res.body) throw new Error('stream unavailable');
        connected = true;
        retry = minRetry;
        options.onOpen?.();
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = '';
        let event = 'message';
        let data = '';
        let id: string | null = null;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += value;
          if (buffer.length > 1_000_000) throw new Error('stream line too long');
          let nl: number;
          while ((nl = buffer.search(/\r?\n/)) >= 0) {
            const line = buffer.slice(0, nl);
            buffer = buffer.slice(nl + (buffer[nl] === '\r' ? 2 : 1));
            if (line === '') {
              if (id !== null) lastEventId = id;
              if (event === 'change') options.onChange();
              else if (event === 'auth') {
                let reason = 'invalid_token';
                try {
                  reason = (JSON.parse(data) as { reason?: string }).reason ?? reason;
                } catch {
                  // keep the default
                }
                running = false;
                options.onAuthEnded(reason);
              }
              event = 'message';
              data = '';
              id = null;
              continue;
            }
            if (line.startsWith(':')) continue;
            const colon = line.indexOf(':');
            const field = colon < 0 ? line : line.slice(0, colon);
            const val = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
            if (field === 'event') event = val;
            else if (field === 'data') data = data ? `${data}\n${val}` : val;
            else if (field === 'id' && !val.includes('\0')) id = val;
          }
          if (!running) break;
        }
        await reader.cancel().catch(() => undefined);
      } catch {
        // network error, server restart or stop(): retry below
      } finally {
        connected = false;
        abort = null;
      }
      if (!running || gen !== generation) break;
      await sleep(retry);
      retry = Math.min(retry * 2, maxRetry);
    }
  }

  return {
    start() {
      if (running) return;
      running = true;
      generation += 1;
      void loop(generation);
    },
    stop() {
      running = false;
      generation += 1;
      abort?.abort();
      wake?.();
    },
    get running() {
      return running;
    },
    get connected() {
      return connected;
    },
  };
}
