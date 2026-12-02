// ISS-050: photo preparation off the main thread. The worker client is driven here by a
// simulated worker (the real handler, run in-process, asynchronously) so the protocol, the
// page-decode path, cancelling, crashes and the main-thread fallback are tested without a
// browser. tests/browser.test.ts measures the real worker in Chrome (long tasks, cancel latency).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodePng, preprocessRota, resolveLimits, type ImagePreparer } from '../src/image/index';
import { createInThreadPreparer } from '../src/image/preparer';
import { createWorkerPreparer } from '../src/engines/prepare-client';
import { handlePrepare } from '../src/engines/prepare-worker';
import type { WorkerLike } from '../src/engines/tesseract-worker-client';
import type { FromWorker, ToWorker } from '../src/engines/worker-protocol';
import { createNodeImageDecoder } from '../src/node/png';

/** A synthetic page: shaded paper with rows of dark "words" and a slight tilt. */
function page(w = 640, h = 420): Uint8Array {
  const data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const shade = 200 + Math.round((40 * x) / w);
      const row = Math.floor((y - x * 0.02) / 30);
      const inWord = row > 1 && row < 12 && (y - x * 0.02) % 30 > 8 && (y - x * 0.02) % 30 < 20 && Math.floor(x / 22) % 3 !== 2 && x > 40 && x < w - 40;
      data[y * w + x] = inWord ? 40 : shade;
    }
  }
  return encodePng({ width: w, height: h, data });
}

const limits = resolveLimits({ prepareTimeoutMs: 20_000 });
const request = (bytes: Uint8Array, signal?: AbortSignal) => ({ bytes, mimeType: 'image/png', preprocess: {}, limits, ...(signal ? { signal } : {}) });

interface SimOptions {
  /** Extra delay before the worker answers (a long step). */
  delayMs?: number;
  /** Fire 'error' instead of answering, before or after the first answer. */
  crash?: 'at-start' | 'second-message';
}

/** In-process stand-in for `new Worker('rota-ocr-worker.js')`, using the worker's real prepare handler. */
function simulatedWorker(stats: { created: number; terminated: number; messages: ToWorker[] }, sim: SimOptions = {}): () => WorkerLike {
  return () => {
    stats.created++;
    const listeners: { message: ((e: { data: FromWorker }) => void)[]; error: ((e: unknown) => void)[] } = { message: [], error: [] };
    let alive = true;
    let seen = 0;
    return {
      postMessage(message: ToWorker) {
        stats.messages.push(message);
        seen++;
        const n = seen;
        setTimeout(() => {
          if (!alive) return;
          if ((sim.crash === 'at-start' && n === 1) || (sim.crash === 'second-message' && n >= 2)) {
            for (const f of listeners.error) f(new Error('worker script failed'));
            return;
          }
          if (message.type !== 'prepare') return;
          void handlePrepare(message, (m) => {
            if (alive) for (const f of listeners.message) f({ data: m });
          });
        }, sim.delayMs ?? 0);
      },
      addEventListener(type: 'message' | 'error', fn: (e: never) => void) {
        (listeners[type] as ((e: never) => void)[]).push(fn);
      },
      terminate() {
        alive = false;
        stats.terminated++;
      },
    } as WorkerLike;
  };
}

test('ISS-050 worker preparer: same page as the in-thread pipeline; a worker without a decoder gets RGBA from the page once', async () => {
  const bytes = page();
  const decoded = await createNodeImageDecoder().decode(bytes, 'image/png');
  assert.ok(decoded.ok);
  const expected = preprocessRota(decoded.value, { maxWorkingPixels: limits.maxDecodedPixels });
  assert.ok(expected.ok);
  const stats = { created: 0, terminated: 0, messages: [] as ToWorker[] };
  let pageDecodes = 0;
  const nodeDecoder = createNodeImageDecoder();
  const preparer = createWorkerPreparer({ createWorker: simulatedWorker(stats), pageDecoder: { name: 'spy', decode: (...a) => (pageDecodes++, nodeDecoder.decode(...a)) } });
  assert.equal(preparer.offMainThread, true);
  for (let i = 0; i < 2; i++) {
    const r = await preparer.prepare(request(bytes));
    assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
    assert.deepEqual([r.value.image.width, r.value.image.height], [expected.value.image.width, expected.value.image.height]);
    assert.ok(Buffer.from(r.value.image.data).equals(Buffer.from(expected.value.image.data)), 'identical pixels');
    assert.deepEqual(r.value.transforms, expected.value.transforms);
    assert.deepEqual(r.value.report, expected.value.report);
  }
  // Node has no OffscreenCanvas: the worker said so once, then got RGBA every time.
  assert.deepEqual(stats.messages.map((m) => (m.type === 'prepare' ? (m.bytes ? 'bytes' : 'rgba') : m.type)), ['bytes', 'rgba', 'rgba']);
  assert.equal(pageDecodes, 2);
  assert.equal(stats.created, 1, 'one worker for both photos');
  await preparer.dispose?.();
  assert.equal(stats.terminated, 1);
});

test('ISS-050 worker preparer: cancel answers at once and stops the worker; the next photo starts a new one', async () => {
  const stats = { created: 0, terminated: 0, messages: [] as ToWorker[] };
  const preparer = createWorkerPreparer({ createWorker: simulatedWorker(stats, { delayMs: 2_000 }), pageDecoder: createNodeImageDecoder() });
  const ac = new AbortController();
  const started = performance.now();
  const pending = preparer.prepare(request(page(), ac.signal));
  setTimeout(() => ac.abort(), 30);
  const r = await pending;
  const took = performance.now() - started;
  assert.ok(!r.ok && r.error.reason === 'cancelled');
  assert.ok(took < 30 + 100, `cancelled within 100 ms of abort() (took ${Math.round(took)} ms from the start)`);
  assert.equal(stats.terminated, 1);
  const next = await createWorkerPreparer({ createWorker: simulatedWorker(stats), pageDecoder: createNodeImageDecoder() }).prepare(request(page()));
  assert.ok(next.ok);
  const already = new AbortController();
  already.abort();
  const none = await preparer.prepare(request(page(), already.signal));
  assert.ok(!none.ok && none.error.reason === 'cancelled');
});

test('ISS-050 worker preparer: no worker here (or its script fails) falls back to the main thread; a later crash is engine_failed, not cancelled', async () => {
  const fallbackCalls: string[] = [];
  const inThread = createInThreadPreparer(createNodeImageDecoder());
  const fallback = (): ImagePreparer => ({ name: 'fallback', offMainThread: false, prepare: (req) => (fallbackCalls.push('used'), inThread.prepare(req)) });
  // Worker constructor throws (no Worker, CSP refuses it).
  const noWorker = createWorkerPreparer({ createWorker: () => { throw new Error('Workers are not available'); }, fallback });
  const a = await noWorker.prepare(request(page()));
  assert.ok(a.ok && noWorker.offMainThread === false);
  assert.equal(fallbackCalls.length, 1);
  const unavailable = await createWorkerPreparer({ createWorker: () => { throw new Error('no'); } }).prepare(request(page()));
  assert.ok(!unavailable.ok && unavailable.error.reason === 'engine_unavailable');
  // The script fails before it ever answers: this photo and the next use the fallback.
  const stats = { created: 0, terminated: 0, messages: [] as ToWorker[] };
  const failing = createWorkerPreparer({ createWorker: simulatedWorker(stats, { crash: 'at-start' }), pageDecoder: createNodeImageDecoder(), fallback });
  const b = await failing.prepare(request(page()));
  assert.ok(b.ok, JSON.stringify(!b.ok && b.error));
  const c = await failing.prepare(request(page()));
  assert.ok(c.ok);
  assert.deepEqual([fallbackCalls.length, stats.created], [3, 1]);
  // A worker that worked and then crashes: an engine failure for that photo, never "cancelled".
  const crashStats = { created: 0, terminated: 0, messages: [] as ToWorker[] };
  const crashing = createWorkerPreparer({ createWorker: simulatedWorker(crashStats, { crash: 'second-message' }), pageDecoder: createNodeImageDecoder(), fallback });
  const first = await crashing.prepare(request(page()));
  assert.ok(!first.ok && first.error.reason === 'engine_failed', JSON.stringify(first));
});

test('ISS-050 main-thread fallback: gives way between steps and stops at the next step when cancelled', async () => {
  const ac = new AbortController();
  let pauses = 0;
  const preparer = createInThreadPreparer(createNodeImageDecoder(), {
    pause: async () => {
      pauses++;
      if (pauses === 3) ac.abort();
      await new Promise((r) => setTimeout(r, 0));
    },
  });
  const r = await preparer.prepare(request(page(), ac.signal));
  assert.ok(!r.ok && r.error.reason === 'cancelled');
  assert.equal(pauses, 3, 'no further step ran after the abort');
  const full = { n: 0 };
  const counted = createInThreadPreparer(createNodeImageDecoder(), { pause: async () => void full.n++ });
  assert.ok((await counted.prepare(request(page()))).ok);
  assert.ok(full.n >= 8, `the page can paint between at least 8 steps (${full.n})`);
});
