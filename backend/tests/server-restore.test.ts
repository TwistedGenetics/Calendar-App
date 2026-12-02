// SL-DATA-001 (ISS-031), server path over real HTTP and the node:sqlite store:
// a tombstone keeps every field, and restore (single, and in a batch with an
// exact inverse update that clears added fields with null) brings every field
// back. A conflicting restore changes nothing. Synthetic data only.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalendarEvent } from '@synclife/contracts';
import { IDS } from '@synclife/contracts/fixtures';
import { api, errOf, okValue, op, rev, startTestServer, uuid } from './server-helpers';
import type { TestServer } from './server-helpers';

const content = (e: CalendarEvent | undefined): Record<string, unknown> => {
  assert.ok(e, 'event exists');
  const { revision: _r, updatedAt: _u, updatedBy: _b, deletedAt: _d, ...rest } = e as CalendarEvent & Record<string, unknown>;
  return rest;
};

describe('restore keeps every field (HTTP + SQLite)', () => {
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

  test('single restore: every optional field survives the tombstone and comes back', async () => {
    const draft = {
      id: uuid(),
      calendarId: IDS.family,
      title: 'Swimming lessons (synthetic)',
      kind: 'social',
      timing: 'timed',
      start: '2027-01-05T17:30:00Z',
      end: '2027-01-05T18:15:00Z',
      zone: 'Europe/London',
      location: 'Leisure centre, pool 2 (synthetic)',
      notes: 'Goggles, towel; term fee by the 10th (synthetic)',
      breakMinutes: 5,
      shiftCode: 'SW',
      recurrence: { freq: 'weekly', interval: 1, byWeekday: ['TU', 'TH'], until: '2027-03-30', exceptions: ['2027-01-12'] },
      source: { type: 'rota-import', importBatchId: uuid(), sourceFingerprint: 'synthetic-fingerprint-0001' },
    };
    const created = okValue<CalendarEvent>(await api(t.url, 'POST', '/v1/events', { token: jamie, body: { draft, meta: op() } }));
    const tomb = okValue<CalendarEvent>(await api(t.url, 'POST', `/v1/events/${draft.id}/delete`, { token: sam, body: { meta: rev(1) } }));
    assert.ok(tomb.deletedAt);
    assert.deepEqual(content(tomb), content(created), 'tombstone over HTTP');
    assert.deepEqual(content(t.server.core.inspect.event(draft.id)), content(created), 'tombstone in SQLite');
    const changes = okValue<{ events: CalendarEvent[] }>(await api(t.url, 'GET', '/v1/changes', { token: sam }));
    assert.deepEqual(content(changes.events.find((e) => e.id === draft.id)), content(created), 'tombstone in the change feed');

    const restored = okValue<CalendarEvent>(await api(t.url, 'POST', `/v1/events/${draft.id}/restore`, { token: jamie, body: { meta: rev(2) } }));
    assert.deepEqual(content(restored), content(created));
    assert.deepEqual([restored.revision, restored.deletedAt, restored.updatedBy], [3, undefined, IDS.jamie]);
    assert.deepEqual(t.server.core.inspect.event(draft.id), restored);
  });

  test('batch: an import-style update + delete, then its inverse (null clears, restore) is exact; a stale inverse changes nothing', async () => {
    const shift = {
      id: uuid(),
      calendarId: IDS.samWork,
      title: 'Early',
      kind: 'shift',
      timing: 'timed',
      start: '2027-01-05T07:00:00Z',
      end: '2027-01-05T15:00:00Z',
      zone: 'Europe/London',
      notes: 'Badge (synthetic)',
      location: 'Ward 7 (synthetic)',
    };
    const removed = { ...shift, id: uuid(), start: '2027-01-06T07:00:00Z', end: '2027-01-06T15:00:00Z', shiftCode: 'E', breakMinutes: 30, notes: 'Handover (synthetic)' };
    const a = okValue<CalendarEvent>(await api(t.url, 'POST', '/v1/events', { token: sam, body: { draft: shift, meta: op() } }));
    const b = okValue<CalendarEvent>(await api(t.url, 'POST', '/v1/events', { token: sam, body: { draft: removed, meta: op() } }));
    const batch = {
      batchId: uuid(),
      operations: [
        { op: 'update', id: a.id, patch: { title: 'Late', shiftCode: 'L', breakMinutes: 45, start: '2027-01-05T13:00:00Z', end: '2027-01-05T21:00:00Z' }, expectedRevision: 1 },
        { op: 'delete', id: b.id, expectedRevision: 1 },
      ],
    };
    okValue(await api(t.url, 'POST', '/v1/batches', { token: sam, body: { batch, meta: op() } }));
    const inverse = {
      batchId: uuid(),
      operations: [
        { op: 'restore', id: b.id, expectedRevision: 2 },
        { op: 'update', id: a.id, patch: { title: 'Early', shiftCode: null, breakMinutes: null, start: '2027-01-05T07:00:00Z', end: '2027-01-05T15:00:00Z' }, expectedRevision: 2 },
      ],
    };
    // Stale first: the restore expects a revision the tombstone does not have, so the whole batch is refused.
    const stale = { ...inverse, operations: [{ ...inverse.operations[0]!, expectedRevision: 1 }, inverse.operations[1]!] };
    const before = [t.server.core.inspect.event(a.id), t.server.core.inspect.event(b.id)];
    errOf(await api(t.url, 'POST', '/v1/batches', { token: sam, body: { batch: stale, meta: op() } }), 409, 'conflict');
    assert.deepEqual([t.server.core.inspect.event(a.id), t.server.core.inspect.event(b.id)], before, 'nothing changed');

    const r = okValue<{ events: CalendarEvent[] }>(await api(t.url, 'POST', '/v1/batches', { token: sam, body: { batch: inverse, meta: op() } }));
    assert.deepEqual(r.events.map(content), [content(b), content(a)]);
    assert.deepEqual(content(t.server.core.inspect.event(a.id)), content(a));
    assert.deepEqual(content(t.server.core.inspect.event(b.id)), content(b));
    assert.ok(!('shiftCode' in t.server.core.inspect.event(a.id)!), 'a field the update added is cleared again');
  });
});
