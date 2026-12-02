// SL-SEC-004 (ISS-041): realtime streams are bounded. Per-stream buffering is capped
// (at most one queued chunk), change notifications are coalesced to "changes up to
// cursor X", slow consumers are dropped, a global cap sits beside the per-user cap,
// and every ending (client cancel, request abort, sign-out, revocation, lifetime,
// shutdown, slow client) releases every timer, change subscription and abort
// listener. Counted with injected timers and a wrapped core.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter, getEventListeners } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { EventDraft } from '@synclife/contracts';
import { FIXTURE_NOW, IDS } from '@synclife/contracts/fixtures';
import { createFixtureSeed } from '@synclife/sync';
import type { SyncCore } from '@synclife/sync';
import { createSyncServerApp } from '../server/app';
import { createRequestHandler } from '../server/handler';
import type { HandlerOptions, SyncHandler, TimerApi } from '../server/handler';
import { createNodeServer, waitForDrain } from '../server/node-adapter';
import { TEST_SCRYPT, api, okValue, op, startTestServer, uuid, waitFor } from './server-helpers';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const decoder = new TextDecoder();

/** Timers that only fire when the test says so. */
function fakeTimers() {
  let next = 0;
  const live = new Map<number, { fn: () => void; ms: number; kind: 'interval' | 'timeout' }>();
  const api: TimerApi = {
    setInterval: (fn, ms) => (live.set(++next, { fn, ms, kind: 'interval' }), next),
    clearInterval: (h) => void live.delete(h as number),
    setTimeout: (fn, ms) => (live.set(++next, { fn, ms, kind: 'timeout' }), next),
    clearTimeout: (h) => void live.delete(h as number),
  };
  return {
    api,
    live: () => live.size,
    fire(kind: 'interval' | 'timeout', match: (ms: number) => boolean = () => true) {
      for (const [h, t] of [...live]) {
        if (t.kind !== kind || !match(t.ms)) continue;
        if (kind === 'timeout') live.delete(h);
        t.fn();
      }
    },
  };
}

/** Real timers, counted. */
function countingTimers() {
  const live = new Set<unknown>();
  const api: TimerApi = {
    setInterval: (fn, ms) => {
      const h = setInterval(fn, ms);
      live.add(h);
      return h;
    },
    clearInterval: (h) => {
      live.delete(h);
      clearInterval(h as ReturnType<typeof setInterval>);
    },
    setTimeout: (fn, ms) => {
      const h: ReturnType<typeof setTimeout> = setTimeout(() => {
        live.delete(h);
        fn();
      }, ms);
      live.add(h);
      return h;
    },
    clearTimeout: (h) => {
      live.delete(h);
      clearTimeout(h as ReturnType<typeof setTimeout>);
    },
  };
  return { api, live };
}

const tick = () => new Promise((r) => setImmediate(r));

function rig(options: Partial<HandlerOptions> = {}) {
  const app = createSyncServerApp({ dbPath: ':memory:', scrypt: TEST_SCRYPT, seed: createFixtureSeed(), clock: () => FIXTURE_NOW });
  let subscriptions = 0;
  const core: SyncCore = {
    ...app.core,
    onChange(listener) {
      subscriptions += 1;
      const off = app.core.onChange(listener);
      return () => {
        subscriptions -= 1;
        off();
      };
    },
  };
  const timers = fakeTimers();
  const clock = { mono: 0 };
  const handler = createRequestHandler({
    core,
    sha256,
    timers: timers.api,
    monotonic: () => clock.mono,
    heartbeatMs: 1_000,
    maxStreamMs: 60_000,
    slowClientMs: 5_000,
    coalesceMs: 250,
    ...options,
  });
  const jamie = app.core.auth.issueToken(IDS.jamie);
  const sam = app.core.auth.issueToken(IDS.sam);
  const requests: Request[] = [];
  const open = async (token: string, signal?: AbortSignal) => {
    const req = new Request('http://localhost/v1/stream', { headers: { authorization: `Bearer ${token}` }, ...(signal ? { signal } : {}) });
    requests.push(req);
    const res = await handler.handle(req, { ip: '127.0.0.1' });
    return { res, req, reader: res.status === 200 ? res.body!.getReader() : null };
  };
  const call = (verb: string, path: string, token: string, body: unknown) =>
    handler.handle(new Request(`http://localhost${path}`, { method: verb, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }), { ip: '127.0.0.1' });
  const write = (token: string, n: number) => {
    for (let i = 0; i < n; i++) {
      const draft = { id: uuid(), calendarId: IDS.family, title: `Synthetic ${i}`, kind: 'other', timing: 'timed', start: '2026-12-20T10:00:00Z', end: '2026-12-20T11:00:00Z', zone: 'Europe/London' } as EventDraft;
      assert.ok(app.core.createEvent(token, draft, op()).ok);
    }
  };
  /** Nothing is held by any stream: handler books, live timers, change subscriptions, abort listeners. */
  const assertReleased = (label: string) => {
    const s = handler.streamStats();
    assert.deepEqual([s.open, s.subscriptions, s.timers, s.abortListeners], [0, 0, 0, 0], `${label}: handler books`);
    assert.equal(timers.live(), 0, `${label}: live timers`);
    assert.equal(subscriptions, 0, `${label}: change subscriptions`);
    for (const r of requests) assert.equal(getEventListeners(r.signal, 'abort').length, 0, `${label}: abort listeners`);
  };
  return { app, handler, timers, clock, jamie, sam, open, call, write, assertReleased, cursor: (t: string) => (app.core.feedPosition(t) as { ok: true; value: { cursor: string } }).value.cursor };
}

async function readText(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string | null> {
  const r = await reader.read();
  return r.done ? null : decoder.decode(r.value);
}

describe('stream endings release everything (handler level)', () => {
  test('client cancel, request abort, sign-out, lifetime, shutdown', async () => {
    const r = rig();
    // client cancel
    const a = await r.open(r.jamie);
    assert.match((await readText(a.reader!))!, /: connected/);
    await a.reader!.cancel();
    r.assertReleased('cancel');
    // request aborted (client went away)
    const ac = new AbortController();
    const b = await r.open(r.jamie, ac.signal);
    await readText(b.reader!);
    assert.equal(getEventListeners(b.req.signal, 'abort').length, 1, 'one abort listener while open');
    ac.abort();
    r.assertReleased('abort');
    // sign-out of that session: a final auth event, then the end
    const extra = r.app.core.auth.issueToken(IDS.jamie);
    const c = await r.open(extra);
    await readText(c.reader!);
    assert.equal((await r.call('POST', '/v1/auth/sign-out', extra, {})).status, 200);
    assert.match((await readText(c.reader!))!, /event: auth\ndata: \{"reason":"invalid_token"\}/);
    assert.equal(await readText(c.reader!), null);
    r.assertReleased('sign-out');
    // lifetime
    const d = await r.open(r.jamie);
    await readText(d.reader!);
    r.timers.fire('timeout', (ms) => ms === 60_000);
    assert.equal(await readText(d.reader!), null);
    r.assertReleased('lifetime');
    // shutdown
    const e1 = await r.open(r.jamie);
    const e2 = await r.open(r.sam);
    await readText(e1.reader!);
    r.handler.closeStreams();
    assert.equal(await readText(e1.reader!), null);
    await assert.rejects(e2.reader!.read(), 'an unread stream is dropped, not left waiting');
    r.assertReleased('shutdown');
    assert.equal(r.handler.streamStats().opened, 6);
  });

  test('revocation mid-stream (partner removed): auth event, then everything is released', async () => {
    const r = rig();
    const s = await r.open(r.sam);
    await readText(s.reader!);
    assert.equal((await r.call('POST', '/v1/household/remove-partner', r.jamie, {})).status, 200);
    await tick();
    r.timers.fire('timeout', (ms) => ms <= 250); // the coalescing delay
    assert.match((await readText(s.reader!))!, /event: auth\ndata: \{"reason":"membership_revoked"\}/);
    assert.equal(await readText(s.reader!), null);
    r.assertReleased('revocation');
  });

  test('a slow consumer gets at most one queued chunk, then is dropped; nothing leaks', async () => {
    const r = rig();
    const s = await r.open(r.sam);
    // The consumer never reads: the first chunk is still queued.
    for (let round = 0; round < 5; round++) {
      r.write(r.jamie, 100);
      await tick();
      r.timers.fire('timeout', (ms) => ms <= 250);
      r.timers.fire('interval'); // heartbeats find the queue full: no ping is added
    }
    const st = r.handler.streamStats();
    assert.equal(st.changeEvents, 1, 'only the initial notification was ever queued for 500 changes');
    assert.equal(st.open, 1);
    r.clock.mono += 5_001;
    r.timers.fire('interval');
    assert.equal(r.handler.streamStats().slowClosed, 1);
    await assert.rejects(s.reader!.read(), /slow client/);
    r.assertReleased('slow client');
  });

  test('a consumer that falls behind and catches up gets one notification with the latest cursor', async () => {
    const r = rig();
    const s = await r.open(r.sam);
    await readText(s.reader!);
    r.write(r.jamie, 50);
    await tick();
    r.timers.fire('timeout', (ms) => ms <= 250);
    assert.equal(r.handler.streamStats().changeEvents, 2, 'one notification queued (unread)');
    r.write(r.jamie, 50);
    await tick();
    r.clock.mono += 1_000;
    r.timers.fire('timeout', (ms) => ms <= 250);
    assert.equal(r.handler.streamStats().changeEvents, 2, 'the queue is full: merged, not queued');
    const first = (await readText(s.reader!))!;
    const second = (await readText(s.reader!))!; // pull() delivers what waited
    const ids = [...`${first}${second}`.matchAll(/^id: (.+)$/gm)].map((m) => m[1]);
    assert.equal(ids.length, 2);
    assert.equal(ids[1], r.cursor(r.sam), '"changes available up to the latest cursor"');
    assert.equal(r.handler.streamStats().changeEvents, 3, '100 changes cost two notifications');
    await s.reader!.cancel();
    r.assertReleased('caught up');
  });

  test('a burst to a fast consumer is coalesced into one notification', async () => {
    const r = rig();
    const s = await r.open(r.sam);
    await readText(s.reader!);
    const next = s.reader!.read();
    r.write(r.jamie, 100);
    await tick();
    assert.equal(r.handler.streamStats().changeEvents, 1, 'held for the coalescing window');
    r.timers.fire('timeout', (ms) => ms <= 250);
    const text = decoder.decode((await next).value);
    assert.equal(text, `event: change\nid: ${r.cursor(r.sam)}\ndata: {"cursor":"${r.cursor(r.sam)}"}\n\n`);
    assert.equal(r.handler.streamStats().changeEvents, 2);
    await s.reader!.cancel();
    r.assertReleased('burst');
  });

  test('global stream cap beside the per-user cap', async () => {
    const r = rig({ maxStreams: 3, rateLimits: { streamsPerUser: 2 } });
    const held = [await r.open(r.jamie), await r.open(r.jamie)];
    const third = await r.open(r.jamie);
    assert.equal(third.res.status, 429, 'per user');
    held.push(await r.open(r.sam));
    const over = await r.open(r.sam);
    assert.equal(over.res.status, 503, 'global');
    const body = (await over.res.json()) as { error: { reason: string } };
    assert.equal(body.error.reason, 'server_busy');
    assert.ok(Number(over.res.headers.get('retry-after')) > 0);
    for (const h of held) await h.reader!.cancel();
    r.assertReleased('caps');
  });
});

describe('node adapter', () => {
  test('waitForDrain removes both listeners whichever way it ends', async () => {
    const res = new EventEmitter() as EventEmitter & { once: EventEmitter['once']; off: EventEmitter['off'] };
    for (let i = 0; i < 50; i++) {
      const p = waitForDrain(res as never);
      res.emit('drain');
      assert.equal(await p, 'drain');
    }
    assert.deepEqual([res.listenerCount('drain'), res.listenerCount('close')], [0, 0], 'no listener piles up across drains');
    const closed = waitForDrain(res as never);
    res.emit('close');
    assert.equal(await closed, 'close');
    let stop!: () => void;
    const stopped = waitForDrain(res as never, new Promise<void>((r) => (stop = r)));
    stop();
    assert.equal(await stopped, 'stopped');
    assert.deepEqual([res.listenerCount('drain'), res.listenerCount('close')], [0, 0]);
  });

  test('a body stream that errors (a dropped slow client) cuts the connection; the server keeps serving', async () => {
    const handler: SyncHandler = {
      async handle() {
        let n = 0;
        const body = new ReadableStream<Uint8Array>({
          pull(c) {
            n += 1;
            if (n === 1) c.enqueue(new TextEncoder().encode(': hello\n\n'));
            else setTimeout(() => c.error(new Error('slow client')), 20);
          },
        });
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      },
      closeStreams: () => undefined,
      openStreams: () => 0,
      streamStats: () => ({ open: 0, subscriptions: 0, timers: 0, abortListeners: 0, opened: 0, slowClosed: 0, changeEvents: 0 }),
    };
    const server = createNodeServer(handler);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
      const res = await fetch(url);
      await assert.rejects(res.text(), 'the response is cut, not completed');
      const again = await fetch(url);
      assert.equal(again.status, 200);
      await again.body?.cancel();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe('over HTTP: real timers, counted', () => {
  test('disconnect, abort, sign-out, revocation and lifetime all release their timers and subscriptions', async () => {
    const counted = countingTimers();
    const t = await startTestServer({ timers: counted.api, heartbeatMs: 40, coalesceMs: 10, maxStreamMs: 30_000 });
    const released = () => {
      const s = t.server.handler.streamStats();
      return s.open === 0 && s.subscriptions === 0 && s.timers === 0 && s.abortListeners === 0 && counted.live.size === 0;
    };
    try {
      const jamie = t.server.core.auth.issueToken(IDS.jamie);
      const sam = t.server.core.auth.issueToken(IDS.sam);
      const extra = t.server.core.auth.issueToken(IDS.jamie);
      const open = async (token: string) => {
        const controller = new AbortController();
        const res = await fetch(`${t.url}/v1/stream`, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal });
        assert.equal(res.status, 200);
        const reader = res.body!.getReader();
        await reader.read();
        return { controller, reader };
      };
      const streams = [await open(jamie), await open(jamie), await open(extra), await open(sam)];
      assert.equal(t.server.handler.streamStats().open, 4);
      assert.ok(counted.live.size >= 8, 'heartbeat and lifetime timers per stream');
      // A burst of writes while all four are open.
      for (let i = 0; i < 30; i++) {
        okValue(await api(t.url, 'POST', '/v1/events', { token: jamie, body: { draft: { id: uuid(), calendarId: IDS.family, title: 'x', kind: 'other', timing: 'timed', start: '2026-12-20T10:00:00Z', end: '2026-12-20T11:00:00Z', zone: 'Europe/London' }, meta: op() } }));
      }
      streams[0]!.controller.abort(); // client abort
      await streams[1]!.reader.cancel(); // client closes the body
      okValue(await api(t.url, 'POST', '/v1/auth/sign-out', { token: extra, body: {} })); // sign-out
      okValue(await api(t.url, 'POST', '/v1/household/remove-partner', { token: jamie, body: {} })); // revocation
      await waitFor(released, 'every stream released');
      // With real timers, whether writes fall inside one coalescing window (10 ms here) depends on the
      // runner's speed (CI run 46810004320 saw no coalescing: 124). Coalescing itself is proven with
      // fake timers above ("a burst to a fast consumer is coalesced"); here the bound holds by construction: never more than one notification
      // per write per stream, plus one first-chunk cursor per stream (no amplification).
      const sent = t.server.handler.streamStats().changeEvents;
      assert.ok(sent <= 4 * 30 + 4, `at most one notification per write per stream: ${sent} for 30 writes x 4 streams`);
    } finally {
      await t.stop();
    }
    assert.equal(counted.live.size, 0);
  });

  test('the maximum stream lifetime ends a stream and releases it', async () => {
    const counted = countingTimers();
    const t = await startTestServer({ timers: counted.api, heartbeatMs: 1_000, maxStreamMs: 150 });
    try {
      const res = await fetch(`${t.url}/v1/stream`, { headers: { authorization: `Bearer ${t.server.core.auth.issueToken(IDS.sam)}` } });
      const text = await res.text(); // ends by itself
      assert.match(text, /: connected/);
      await waitFor(() => t.server.handler.streamStats().open === 0 && counted.live.size === 0, 'released after the lifetime');
    } finally {
      await t.stop();
    }
  });
});
