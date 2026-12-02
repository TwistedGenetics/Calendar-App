// Server-Sent Events over real HTTP: change notifications carry only the cursor,
// resume with Last-Event-ID, end with an `auth` event on sign-out and removal,
// per-user stream cap; and a third member is refused even with a valid invite.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { EVENTS, IDS } from '@synclife/contracts/fixtures';
import { createFixtureSeed } from '@synclife/sync';
import { api, errOf, okValue, op, signUp, startTestServer, uuid } from './server-helpers';
import type { TestServer } from './server-helpers';

interface Sse {
  events: { event: string; id: string | null; data: string }[];
  raw: string;
  close(): void;
  waitFor(pred: (e: { event: string; id: string | null; data: string }) => boolean, label: string, ms?: number): Promise<{ event: string; id: string | null; data: string }>;
  ended: Promise<void>;
}

async function openStream(url: string, token: string, lastEventId?: string): Promise<{ status: number; sse: Sse | null; body?: unknown }> {
  const controller = new AbortController();
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: 'text/event-stream' };
  if (lastEventId) headers['last-event-id'] = lastEventId;
  const res = await fetch(`${url}/v1/stream`, { headers, signal: controller.signal });
  if (res.status !== 200) return { status: res.status, sse: null, body: await res.json() };
  assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
  const sse: Sse = {
    events: [],
    raw: '',
    close: () => controller.abort(),
    ended: Promise.resolve(),
    async waitFor(pred, label, ms = 3000) {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        const hit = sse.events.find(pred);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.fail(`no SSE event: ${label}; got ${JSON.stringify(sse.events)}`);
    },
  };
  sse.ended = (async () => {
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        sse.raw += value;
        buffer += value;
        let i: number;
        while ((i = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, i);
          buffer = buffer.slice(i + 2);
          const fields = Object.fromEntries(block.split('\n').filter((l) => !l.startsWith(':') && l.includes(':')).map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]));
          if (fields.event) sse.events.push({ event: fields.event, id: fields.id ?? null, data: fields.data ?? '' });
        }
      }
    } catch {
      // aborted
    }
  })();
  return { status: 200, sse };
}

describe('realtime stream (SSE) over HTTP', () => {
  let t: TestServer;
  let jamie: string;
  let sam: string;
  before(async () => {
    t = await startTestServer();
    jamie = t.server.core.auth.issueToken(IDS.jamie);
    sam = t.server.core.auth.issueToken(IDS.sam);
  });
  after(async () => {
    await t.stop();
  });

  test('notifies with the cursor only, and resumes from Last-Event-ID', async () => {
    const first = await openStream(t.url, sam);
    const hello = await first.sse!.waitFor((e) => e.event === 'change', 'initial position');
    assert.deepEqual(JSON.parse(hello.data), { cursor: hello.id });
    const draft = { id: uuid(), calendarId: IDS.family, title: 'Secret dinner plans', kind: 'social', timing: 'timed', start: '2026-12-20T18:00:00Z', end: '2026-12-20T20:00:00Z', zone: 'Europe/London' };
    okValue(await api(t.url, 'POST', '/v1/events', { token: jamie, body: { draft, meta: op() } }));
    const next = await first.sse!.waitFor((e) => e.event === 'change' && e.id !== hello.id, 'change after a write');
    assert.ok(!first.sse!.raw.includes('Secret dinner'), 'no calendar content on the stream');
    first.sse!.close();

    // Up to date: no immediate change event.
    const current = await openStream(t.url, sam, next.id!);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(current.sse!.events.filter((e) => e.event === 'change').length, 0);
    current.sse!.close();
    // Behind: told at once.
    const behind = await openStream(t.url, sam, hello.id!);
    const resumed = await behind.sse!.waitFor((e) => e.event === 'change', 'resume from an older cursor');
    assert.equal(resumed.id, next.id);
    behind.sse!.close();
  });

  test('unauthenticated, outsider-isolated and capped', async () => {
    const none = await openStream(t.url, 'slt_not_a_real_token_aaaaaaaaaaaaaaaaaaaaaaaaaaa');
    assert.equal(none.status, 401);
    const outsider = await openStream(t.url, t.server.core.auth.issueToken(IDS.outsider));
    await outsider.sse!.waitFor((e) => e.event === 'change', 'outsider initial');
    const count = outsider.sse!.events.length;
    okValue(await api(t.url, 'PATCH', `/v1/events/${EVENTS.familyDinner.id}`, { token: jamie, body: { patch: { notes: 'x' }, meta: { operationId: uuid(), expectedRevision: 1 } } }));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(outsider.sse!.events.length, count, 'another household’s writes are not signalled');
    outsider.sse!.close();
    const streams = [];
    for (let i = 0; i < 4; i++) streams.push(await openStream(t.url, jamie));
    const fifth = await openStream(t.url, jamie);
    assert.equal(fifth.status, 429);
    for (const s of streams) s.sse!.close();
    await new Promise((r) => setTimeout(r, 100));
  });

  test('sign-out and removal end the stream with an auth event', async () => {
    const extra = t.server.core.auth.issueToken(IDS.jamie);
    const s1 = await openStream(t.url, extra);
    await s1.sse!.waitFor((e) => e.event === 'change', 'open');
    okValue(await api(t.url, 'POST', '/v1/auth/sign-out', { token: extra, body: {} }));
    await s1.sse!.ended;
    const s2 = await openStream(t.url, sam);
    await s2.sse!.waitFor((e) => e.event === 'change', 'open');
    okValue(await api(t.url, 'POST', '/v1/household/remove-partner', { token: jamie, body: {} }));
    const ended = await s2.sse!.waitFor((e) => e.event === 'auth', 'auth event');
    assert.equal(JSON.parse(ended.data).reason, 'membership_revoked');
    await s2.sse!.ended;
    assert.equal(t.server.handler.openStreams(), 0);
    assert.equal((await openStream(t.url, sam)).status, 403);
  });
});

describe('third member over HTTP', () => {
  test('a paired household refuses a third member even with a still-valid invite', async () => {
    const seed = createFixtureSeed();
    seed.invites = [{ code: 'TH1RD-MEMBR-C0DE5-00000', householdId: IDS.household, createdBy: IDS.jamie, expiresAt: '2027-01-01T00:00:00Z' }];
    const t = await startTestServer({ seed });
    try {
      const cleo = await signUp(t.url, 'cleo@example.test', 'Cleo');
      const e = errOf(await api(t.url, 'POST', '/v1/invites/accept', { token: cleo.token, body: { code: 'TH1RD-MEMBR-C0DE5-00000', workCalendar: { name: 'Cleo', color: '#E5484D' } } }), 403);
      assert.equal(e.reason, 'household_full');
      assert.equal(okValue<{ members: unknown[] }>(await api(t.url, 'GET', '/v1/session', { token: t.server.core.auth.issueToken(IDS.jamie) })).members.length, 2);
    } finally {
      await t.stop();
    }
  });
});
