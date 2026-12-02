// Contract v0.3 event fields through the sync stack (core, client cache, partner,
// backup): `leaveCoversWork` (clearable, ISS-060) is stored, synced, cleared with
// null and kept in tombstones; `source.type: 'ics-import'` is accepted. Synthetic data.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalendarEvent, EventDraft } from '@synclife/contracts';
import { FIXTURE_ZONE, IDS } from '@synclife/contracts/fixtures';
import { connectLocalClient } from '@synclife/sync';
import type { MemoryBackend, MemoryKeyValueStore } from '@synclife/sync';
import { WINDOW, content, expectOk, op, rev, setup, uuid } from './helpers';

const PREFIX = 'synclife.sync.v1:';
const client = (backend: MemoryBackend, userId: string) => connectLocalClient<MemoryKeyValueStore>(backend, userId, { realtime: false });

async function listed(c: { listEvents: (q: { window: typeof WINDOW; includeDeleted?: boolean }) => Promise<unknown> }) {
  const r = (await c.listEvents({ window: WINDOW, includeDeleted: true })) as { ok: true; value: CalendarEvent[] } | { ok: false };
  if (!r.ok) assert.fail('listEvents failed');
  return new Map(r.value.map((e) => [e.id, e]));
}

const leave = (): EventDraft =>
  ({
    id: uuid(),
    calendarId: IDS.jamieWork,
    title: 'Annual leave (synthetic)',
    kind: 'leave',
    timing: 'all-day',
    startDate: '2027-03-01',
    endDate: '2027-03-06',
    zone: FIXTURE_ZONE,
    shiftCode: 'AL',
    leaveCoversWork: true,
  }) as EventDraft;

describe('contract v0.3 fields through sync', () => {
  test('leaveCoversWork: stored, synced to the partner, persisted, set false, cleared with null, kept in a tombstone and a backup', async () => {
    const { backend } = setup();
    const jamie = client(backend, IDS.jamie);
    const sam = client(backend, IDS.sam);
    await jamie.client.start();
    await sam.client.start();
    const created = expectOk(await jamie.client.createEvent(leave(), op()));
    assert.equal(created.leaveCoversWork, true);
    assert.equal(backend.inspect.event(created.id)?.leaveCoversWork, true);
    expectOk(await sam.client.sync());
    assert.equal((await listed(sam.client)).get(created.id)?.leaveCoversWork, true, 'the partner has it');
    assert.equal((JSON.parse(sam.store.snapshot()[`${PREFIX}event:${created.id}`]!) as CalendarEvent).leaveCoversWork, true, 'persisted in the cache');

    const no = expectOk(await jamie.client.updateEvent(created.id, { leaveCoversWork: false }, rev(1)));
    assert.equal(no.leaveCoversWork, false);
    const cleared = expectOk(await jamie.client.updateEvent(created.id, { leaveCoversWork: null }, rev(2)));
    assert.ok(!('leaveCoversWork' in cleared), 'null clears it (CLEARABLE_EVENT_FIELDS)');
    expectOk(await sam.client.sync());
    assert.ok(!('leaveCoversWork' in (await listed(sam.client)).get(created.id)!));

    const set = expectOk(await jamie.client.updateEvent(created.id, { leaveCoversWork: true }, rev(3)));
    const tomb = expectOk(await jamie.client.deleteEvent(created.id, rev(4)));
    assert.equal(tomb.leaveCoversWork, true, 'the tombstone keeps it');
    const back = expectOk(await jamie.client.restoreEvent(created.id, rev(5)));
    assert.deepEqual(content(back), content(set));

    const exported = expectOk(backend.exportHousehold(backend.auth.issueToken(IDS.jamie)));
    assert.equal(exported.events.find((e) => e.id === created.id)?.leaveCoversWork, true, 'in the backup');
  });

  test('a patch with a wrong type for leaveCoversWork is refused before queueing', async () => {
    const { backend } = setup();
    const jamie = client(backend, IDS.jamie);
    await jamie.client.start();
    const created = expectOk(await jamie.client.createEvent(leave(), op()));
    const r = await jamie.client.updateEvent(created.id, { leaveCoversWork: 'yes' } as never, rev(1));
    assert.equal(r.ok, false);
    assert.equal(jamie.client.getSyncState().pendingOperations, 0);
  });

  test("source.type 'ics-import' is accepted end to end", async () => {
    const { backend } = setup();
    const jamie = client(backend, IDS.jamie);
    await jamie.client.start();
    const draft = { ...leave(), kind: 'holiday', calendarId: IDS.family, source: { type: 'ics-import', importBatchId: uuid(), sourceFingerprint: 'synthetic-ics-0001' } } as EventDraft;
    delete (draft as unknown as Record<string, unknown>).leaveCoversWork;
    const created = expectOk(await jamie.client.createEvent(draft, op()));
    assert.equal(created.source?.type, 'ics-import');
    assert.equal(backend.inspect.event(created.id)?.source?.type, 'ics-import');
  });
});
