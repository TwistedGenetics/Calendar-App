// ui-008 (contract v0.3): the HTTP transport says why a request failed, in
// ContractError.reason (device_offline, network, timeout, server_error,
// bad_response) with ContractError.status for responses. Codes keep their meaning
// (offline/unknown are transient, so queued work is kept). Fake fetch only.
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ContractError, Result } from '@synclife/contracts';
import { createHttpTransport } from '@synclife/sync';

const BASE = 'https://calendar.example.test';

type Script = (url: string, init?: RequestInit) => Promise<Response>;

function transport(script: Script, timeoutMs = 200) {
  const calls: string[] = [];
  const t = createHttpTransport({
    baseUrl: BASE,
    getToken: async () => 'slt_synthetic_token_for_transport_tests',
    fetch: ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      return script(url, init);
    }) as typeof fetch,
    timeoutMs,
    probeMinMs: 5_000,
    probeMaxMs: 5_000,
  });
  return { t, calls };
}

const failed = (r: Result<unknown>): ContractError => {
  assert.equal(r.ok, false, 'expected a failure');
  return (r as { ok: false; error: ContractError }).error;
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const html = (status: number) => new Response('<!doctype html><title>Not here</title>', { status, headers: { 'content-type': 'text/html' } });

describe('transport failure reasons (ui-008)', () => {
  const opened: { close(): void }[] = [];
  afterEach(() => {
    for (const o of opened.splice(0)) o.close();
  });

  test('network: fetch rejected; while latched the reason stays network, and lastFailure says so', async () => {
    const { t, calls } = transport(() => Promise.reject(new TypeError('fetch failed')));
    opened.push(t);
    const e = failed(await t.call('getSession'));
    assert.deepEqual([e.code, e.reason, e.status], ['offline', 'network', undefined]);
    assert.equal(t.isOnline(), false);
    const latched = failed(await t.call('getSession'));
    assert.deepEqual([latched.code, latched.reason], ['offline', 'network']);
    assert.notEqual(latched.message, 'You are offline');
    assert.equal(calls.length, 1, 'not sent while latched');
    assert.deepEqual(t.lastFailure(), { reason: 'network' });
  });

  test('timeout: aborted by the transport’s own timer', async () => {
    const { t } = transport(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
      50,
    );
    opened.push(t);
    const e = failed(await t.call('getSession'));
    assert.deepEqual([e.code, e.reason], ['offline', 'timeout']);
    assert.equal(failed(await t.call('getSession')).reason, 'timeout', 'latched with the same reason');
  });

  test('device_offline: the platform says so (network event or navigator.onLine), nothing is sent', async () => {
    const { t, calls } = transport(async () => json(200, { ok: true, value: null }));
    opened.push(t);
    t.setOnline(false);
    const e = failed(await t.call('getSession'));
    assert.deepEqual([e.code, e.reason], ['offline', 'device_offline']);
    assert.equal(calls.length, 0);
    t.setOnline(true);
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')!;
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
    try {
      const { t: t2, calls: calls2 } = transport(async () => json(200, { ok: true, value: null }));
      opened.push(t2);
      assert.equal(failed(await t2.call('getSession')).reason, 'device_offline');
      assert.equal(calls2.length, 0);
    } finally {
      Object.defineProperty(globalThis, 'navigator', descriptor);
    }
  });

  test('server_error and bad_response carry the HTTP status; the code stays unknown (queues kept)', async () => {
    const answers = [html(502), new Response('', { status: 500 }), html(200), html(404), new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }), json(200, [1, 2])];
    const { t } = transport(async () => answers.shift()!);
    opened.push(t);
    const got = [];
    for (let i = 0; i < 6; i++) {
      const e = failed(await t.call('getSession'));
      got.push([e.code, e.reason, e.status]);
    }
    assert.deepEqual(got, [
      ['unknown', 'server_error', 502],
      ['unknown', 'server_error', 500],
      ['unknown', 'bad_response', 200],
      ['unknown', 'bad_response', 404],
      ['unknown', 'bad_response', 200],
      ['unknown', 'bad_response', 200],
    ]);
    assert.equal(t.isOnline(), true, 'an answer means the server is reachable: no offline latch');
    assert.deepEqual(t.lastFailure(), { reason: 'bad_response', status: 200 });
  });

  test('the server’s own errors keep their code and reason and gain the status', async () => {
    const answers = [
      json(409, { ok: false, error: { code: 'conflict', message: 'Changed', reason: 'revision_mismatch', current: { id: 'x' } } }),
      json(503, { ok: false, error: { code: 'unknown', message: 'Busy', reason: 'server_busy' } }),
      json(429, { ok: false, error: { code: 'unknown', message: 'Wait', reason: 'rate_limited' } }),
      json(200, { ok: true, value: { fine: true } }),
    ];
    const { t } = transport(async () => answers.shift()!);
    opened.push(t);
    const conflict = failed(await t.call('getSession'));
    assert.deepEqual([conflict.code, conflict.reason, conflict.status, conflict.current], ['conflict', 'revision_mismatch', 409, { id: 'x' }]);
    assert.deepEqual([failed(await t.call('getSession')).reason, failed(await t.call('getSession')).status], ['server_busy', 429]);
    const okay = await t.call('getSession');
    assert.ok(okay.ok);
    assert.equal(t.lastFailure(), null, 'a success clears it');
  });
});
