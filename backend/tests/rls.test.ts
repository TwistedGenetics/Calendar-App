// RLS tests against a throwaway local PostgreSQL cluster (see pg-harness.ts).
// Every client statement runs as the `authenticator` login role switched to
// `authenticated`, with the JWT subject set the way PostgREST would set it.
// Matrix and tampering checks run inside transactions that are rolled back,
// so they cannot affect each other.
//
// Run from the repository root:
//   node --import tsx --test backend/tests/rls.test.ts
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCalendar, parseCalendarEvent } from '@synclife/contracts';
import type { CalendarEvent } from '@synclife/contracts';
import { AUTHZ_MATRIX, EVENTS, IDS, MARKER_EVENTS, SCENARIOS, fixtureId } from '@synclife/contracts/fixtures';
import { applyFile, findPgBin, jsonb, lit, runSql, startCluster } from './pg-harness';
import type { Cluster, SqlResult } from './pg-harness';

const BACKEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = findPgBin();

type Actor = 'jamie' | 'sam' | 'outsider' | 'robin' | 'ava' | 'ben' | 'cleo';
const UID: Record<Actor, string> = {
  jamie: IDS.jamie,
  sam: IDS.sam,
  outsider: IDS.outsider,
  robin: fixtureId(0x19a),
  ava: fixtureId(0x301),
  ben: fixtureId(0x302),
  cleo: fixtureId(0x303),
};

let cluster: Cluster | undefined;
const HH = { jamie: '', other: '' };
const CAL = { jamieWork: '', samWork: '', family: '', outsiderWork: '' };

function as(actor: Actor | null, body: string, options: { commit?: boolean; role?: string } = {}): SqlResult {
  const claim = actor ? `set local "request.jwt.claim.sub" = ${lit(UID[actor])};\n` : '';
  const script = `begin;\nset local role ${options.role ?? 'authenticated'};\n${claim}${body}\n${options.commit ? 'commit' : 'rollback'};\n`;
  return runSql(cluster!, 'authenticator', script);
}

function su(body: string, commit = true): SqlResult {
  return runSql(cluster!, 'postgres', `begin;\n${body}\n${commit ? 'commit' : 'rollback'};\n`);
}

function ok(r: SqlResult, label = 'statement'): string {
  if (!r.ok) assert.fail(`${label} failed: ${r.code} ${r.message}`);
  return r.stdout;
}

function fails(r: SqlResult, code: string, label = 'statement'): SqlResult {
  assert.equal(r.ok, false, `${label}: expected ${code} but it succeeded (${r.stdout})`);
  assert.equal(r.code, code, `${label}: got ${r.code} ${r.message}`);
  return r;
}

const json = <T>(r: SqlResult, label?: string): T => JSON.parse(ok(r, label)) as T;

function toDraft(event: CalendarEvent, calendarId: string): Record<string, unknown> {
  const draft: Record<string, unknown> = { ...event, calendarId };
  for (const k of ['householdId', 'revision', 'createdBy', 'updatedBy', 'createdAt', 'updatedAt', 'deletedAt']) delete draft[k];
  return draft;
}

const timedDraft = (calendarId: string, extra: Record<string, unknown> = {}) => ({
  id: crypto.randomUUID(),
  calendarId,
  title: 'SQL synthetic',
  kind: 'other',
  timing: 'timed',
  start: '2026-12-10T10:00:00Z',
  end: '2026-12-10T11:00:00Z',
  zone: 'Europe/London',
  ...extra,
});

const create = (draft: unknown, opId: string = crypto.randomUUID()) => `select public.sync_create_event(${lit(opId)}, ${jsonb(draft)});`;

function pair(owner: Actor, partner: Actor, names: [string, string, string]): string {
  const hh = ok(
    as(owner, `select public.create_household(${lit(names[0])}, ${lit(owner)}, ${lit(owner[0]!.toUpperCase())}, ${lit(`${owner} Work`)}, '#4389EE', ${lit(names[1])}, '#32B99B');`, { commit: true }),
    'create_household',
  );
  const invite = json<{ code: string }>(as(owner, 'select public.create_invite();', { commit: true }), 'create_invite');
  ok(as(partner, `select public.accept_invite(${lit(invite.code)}, ${lit(partner)}, ${lit(partner[0]!.toUpperCase())}, ${lit(names[2])}, '#A16CE5');`, { commit: true }), 'accept_invite');
  return hh;
}

describe('PostgreSQL migrations and RLS (throwaway local cluster)', { skip: bin ? false : 'PostgreSQL server binaries or psql not found' }, () => {
  before(() => {
    cluster = startCluster(bin!);
    applyFile(cluster, path.join(BACKEND, 'local', 'supabase-emulation.sql'));
    // Every versioned migration, in order (0001_init, 0002_contract_v02, ...).
    for (const file of readdirSync(path.join(BACKEND, 'migrations')).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort()) {
      applyFile(cluster, path.join(BACKEND, 'migrations', file));
    }
    ok(su(`insert into auth.users (id) values ${Object.values(UID).map((u) => `(${lit(u)})`).join(', ')};`), 'users');
    HH.jamie = pair('jamie', 'sam', ['Jamie & Sam', 'Family', 'Sam Work']);
    HH.other = pair('outsider', 'robin', ['Casey & Robin', 'Other Family', 'Robin Work']);
    for (const line of ok(su('select id, kind, coalesce(owner_id::text, \'\') from public.calendars;')).split('\n')) {
      const [id, kind, owner] = line.split('|') as [string, string, string];
      if (kind === 'family' && line && id) {
        if (ok(su(`select household_id from public.calendars where id = ${lit(id)};`)) === HH.jamie) CAL.family = id;
      } else if (owner === UID.jamie) CAL.jamieWork = id;
      else if (owner === UID.sam) CAL.samWork = id;
      else if (owner === UID.outsider) CAL.outsiderWork = id;
    }
    assert.ok(CAL.jamieWork && CAL.samWork && CAL.family && CAL.outsiderWork, 'calendars created by pairing');
    const seed: [Actor, CalendarEvent, string][] = [
      ['jamie', EVENTS.jamieOffice, CAL.jamieWork],
      ['sam', EVENTS.samEarly, CAL.samWork],
      ['jamie', EVENTS.familyDinner, CAL.family],
      ['sam', EVENTS.lakeDistrict, CAL.family],
      ['jamie', EVENTS.binsSeries, CAL.family],
    ];
    for (const [actor, event, calendarId] of seed) ok(as(actor, create(toDraft(event, calendarId)), { commit: true }), `seed ${event.title}`);
    ok(as('outsider', create(timedDraft(CAL.outsiderWork, { title: 'Outsider shift' })), { commit: true }), 'seed outsider');
  });

  after(() => {
    const dir = cluster?.dir;
    cluster?.stop();
    if (dir) assert.equal(existsSync(dir), false, 'temporary cluster directory removed');
  });

  test('pairing produced a valid household and RPC output passes the contract validators', () => {
    const pull = json<{ cursor: string; events: unknown[]; calendars: unknown[] }>(as('sam', 'select public.sync_pull(0);'));
    assert.equal(pull.events.length, 5);
    for (const e of pull.events) {
      const parsed = parseCalendarEvent(e);
      assert.ok(parsed.ok, JSON.stringify(!parsed.ok && parsed.error));
      assert.equal(parsed.value.householdId, HH.jamie);
    }
    const kinds = pull.calendars.map((c) => {
      const parsed = parseCalendar(c);
      assert.ok(parsed.ok, JSON.stringify(c));
      return parsed.value.kind;
    });
    assert.deepEqual(kinds.sort(), ['family', 'work', 'work']);
    assert.match(pull.cursor, new RegExp(`^${HH.jamie}:\\d+$`));
  });

  describe('AUTHZ_MATRIX: direct table access and RPCs', () => {
    const TARGET = { jamieWork: EVENTS.jamieOffice.id, samWork: EVENTS.samEarly.id, family: EVENTS.familyDinner.id } as const;
    for (const row of AUTHZ_MATRIX) {
      test(`${row.actor} on ${row.calendar}: read=${row.read} write=${row.write}`, () => {
        const cal = CAL[row.calendar];
        const target = TARGET[row.calendar];
        const [events, calendars] = ok(as(row.actor, `select (select count(*) from public.events where calendar_id = ${lit(cal)}), (select count(*) from public.calendars where id = ${lit(cal)});`))
          .split('|')
          .map(Number);
        assert.equal(events! > 0, row.read, 'events visible');
        assert.equal(calendars, row.read ? 1 : 0, 'calendar visible');

        const insert = as(
          row.actor,
          `insert into public.events (id, calendar_id, title, kind, timing, start_at, end_at, zone) values (${lit(crypto.randomUUID())}, ${lit(cal)}, 'Direct', 'other', 'timed', '2026-12-10T10:00:00Z', '2026-12-10T11:00:00Z', 'Europe/London') returning created_by, household_id;`,
        );
        if (row.write) assert.equal(ok(insert, 'direct insert'), `${UID[row.actor]}|${HH.jamie}`, 'author and household set by the server');
        else fails(insert, '42501', 'direct insert');

        const update = as(row.actor, `with u as (update public.events set title = 'Direct edit', revision = revision + 1 where id = ${lit(target)} returning 1) select count(*) from u;`);
        assert.equal(ok(update, 'direct update'), row.write ? '1' : '0');
        const softDelete = as(row.actor, `with u as (update public.events set deleted_at = now(), revision = revision + 1 where id = ${lit(target)} returning 1) select count(*) from u;`);
        assert.equal(ok(softDelete, 'soft delete'), row.write ? '1' : '0');
        fails(as(row.actor, `delete from public.events where id = ${lit(target)};`), '42501', 'hard delete is never allowed');

        const rpc = as(row.actor, create(timedDraft(cal)));
        if (row.write) ok(rpc, 'rpc create');
        else fails(rpc, '42501', 'rpc create');
      });
    }
  });

  describe('role tampering and escalation', () => {
    test('server-managed columns cannot be supplied or changed directly', () => {
      const cols: Record<string, string> = {
        created_by: lit(UID.sam),
        updated_by: lit(UID.sam),
        household_id: lit(HH.other),
        revision: '7',
        created_at: "'2020-01-01T00:00:00Z'",
        updated_at: "'2030-01-01T00:00:00Z'",
        change_seq: '1',
      };
      for (const [col, value] of Object.entries(cols)) {
        fails(
          as('jamie', `insert into public.events (id, calendar_id, title, kind, timing, start_at, end_at, zone, ${col}) values (${lit(crypto.randomUUID())}, ${lit(CAL.family)}, 'x', 'other', 'timed', '2026-12-10T10:00:00Z', '2026-12-10T11:00:00Z', 'Europe/London', ${value});`),
          '42501',
          `insert ${col}`,
        );
      }
      for (const [col, value] of Object.entries({ ...cols, calendar_id: lit(CAL.samWork), id: lit(crypto.randomUUID()) })) {
        if (col === 'revision') continue;
        fails(as('jamie', `update public.events set ${col} = ${value} where id = ${lit(EVENTS.familyDinner.id)};`), '42501', `update ${col}`);
      }
    });

    test('no silent last-write-wins on direct updates; tombstone times come from the server', () => {
      fails(as('jamie', `update public.events set title = 'x' where id = ${lit(EVENTS.familyDinner.id)};`), 'SL409', 'revision unchanged');
      fails(as('jamie', `update public.events set title = 'x', revision = revision + 2 where id = ${lit(EVENTS.familyDinner.id)};`), 'SL409', 'revision skipped');
      const recent = as('jamie', `update public.events set deleted_at = '2000-01-01T00:00:00Z', revision = revision + 1 where id = ${lit(EVENTS.familyDinner.id)} returning deleted_at > now() - interval '1 minute';`);
      assert.equal(ok(recent), 't');
    });

    test('membership, ownership, roles and invites cannot be changed by a client', () => {
      const attempts = [
        'set role postgres;',
        'reset role; select count(*) from public.events;',
        `update public.calendars set owner_id = ${lit(UID.jamie)} where id = ${lit(CAL.samWork)};`,
        `insert into public.calendars (household_id, kind, owner_id, name, color) values (${lit(HH.jamie)}, 'work', ${lit(UID.jamie)}, 'Extra', '#000000');`,
        `insert into public.household_members (household_id, user_id, display_name, initials) values (${lit(HH.other)}, ${lit(UID.jamie)}, 'Jamie', 'J');`,
        `update public.household_members set revoked_at = now() where user_id = ${lit(UID.sam)};`,
        `update public.households set status = 'pending' where id = ${lit(HH.jamie)};`,
        `insert into public.households (name) values ('Mine');`,
        'select count(*) from public.invites;',
        `insert into public.operation_log (user_id, operation_id, fingerprint, result) values (${lit(UID.sam)}, ${lit(crypto.randomUUID())}, 'x', '{}');`,
      ];
      for (const sql of attempts) fails(as('jamie', sql), '42501', sql);
    });

    test('RPC payloads reject server-managed and unknown fields', () => {
      for (const extra of [{ householdId: HH.other }, { createdBy: UID.sam }, { role: 'owner' }, { revision: 3 }, { deletedAt: '2026-12-01T00:00:00Z' }]) {
        fails(as('sam', create(timedDraft(CAL.family, extra))), 'SL422', JSON.stringify(extra));
      }
      for (const patch of [{ createdBy: UID.jamie }, { calendarId: CAL.samWork }, { title: null }, {}]) {
        fails(as('jamie', `select public.sync_update_event(${lit(crypto.randomUUID())}, ${lit(EVENTS.familyDinner.id)}, ${jsonb(patch)}, 1);`), 'SL422', JSON.stringify(patch));
      }
      fails(as('jamie', create(timedDraft(CAL.family, { title: 42 }))), 'SL422', 'wrong JSON type');
      fails(as('jamie', create(timedDraft(CAL.family, { start: '2026-12-10T10:00:00+01:00' }))), 'SL422', 'non-UTC instant');
    });

    test('anonymous and claim-less requests see and write nothing', () => {
      fails(as(null, 'select count(*) from public.events;', { role: 'anon' }), '42501', 'anon');
      assert.equal(ok(as(null, 'select count(*) from public.events;')), '0');
      fails(as(null, create(timedDraft(CAL.family))), '42501', 'no claim');
    });
  });

  describe('cross-household isolation', () => {
    test('neither household can see or write the other', () => {
      const tables: [string, string][] = [
        ['households', 'id'],
        ['household_members', 'household_id'],
        ['calendars', 'household_id'],
        ['events', 'household_id'],
      ];
      for (const [table, col] of tables) {
        assert.equal(ok(as('outsider', `select count(*) from public.${table} where ${col} = ${lit(HH.jamie)};`)), '0', `outsider ${table}`);
        assert.equal(ok(as('jamie', `select count(*) from public.${table} where ${col} = ${lit(HH.other)};`)), '0', `jamie ${table}`);
      }
      fails(as('outsider', create(timedDraft(CAL.family))), '42501', 'outsider create');
      // Invisible rows are indistinguishable from missing ones (no existence oracle).
      fails(as('outsider', `select public.sync_update_event(${lit(crypto.randomUUID())}, ${lit(EVENTS.familyDinner.id)}, ${jsonb({ title: 'x' })}, 1);`), 'SL404', 'outsider update');
      fails(as('jamie', create(timedDraft(CAL.outsiderWork))), '42501', 'jamie writes outsider calendar');
      const pull = json<{ events: { householdId: string }[] }>(as('outsider', 'select public.sync_pull(0);'));
      assert.ok(pull.events.length > 0 && pull.events.every((e) => e.householdId === HH.other));
    });
  });

  describe('concurrency, idempotency, batches and the change feed', () => {
    test('conflicting edits: the second writer gets SL409 with the current row', () => {
      const first = json<CalendarEvent>(
        as('jamie', `select public.sync_update_event(${lit(crypto.randomUUID())}, ${lit(EVENTS.familyDinner.id)}, ${jsonb({ title: 'Dinner (Jamie)' })}, 1);`, { commit: true }),
      );
      assert.equal(first.revision, 2);
      const second = fails(
        as('sam', `select public.sync_update_event(${lit(crypto.randomUUID())}, ${lit(EVENTS.familyDinner.id)}, ${jsonb({ title: 'Dinner (Sam)' })}, 1);`, { commit: true }),
        'SL409',
      );
      const current = parseCalendarEvent(JSON.parse(second.detail!));
      assert.ok(current.ok);
      assert.equal(current.value.title, 'Dinner (Jamie)');
      assert.equal(ok(su(`select title from public.events where id = ${lit(EVENTS.familyDinner.id)};`)), 'Dinner (Jamie)');
    });

    test('retries with the same operation ID are idempotent and scoped per user', () => {
      const opId = crypto.randomUUID();
      const draft = timedDraft(CAL.family);
      const a = json<CalendarEvent>(as('jamie', create(draft, opId), { commit: true }));
      const b = json<CalendarEvent>(as('jamie', create(draft, opId), { commit: true }));
      assert.deepEqual(b, a);
      assert.equal(ok(su(`select count(*) from public.events where id = ${lit(draft.id)};`)), '1');
      fails(as('jamie', create(timedDraft(CAL.family), opId)), 'SL422', 'reused operation ID');
      const sams = json<CalendarEvent>(as('sam', create(timedDraft(CAL.family), opId), { commit: true }));
      assert.equal(sams.createdBy, UID.sam);
      assert.equal(ok(as('jamie', 'select count(*) from public.operation_log where user_id <> auth.uid();')), '0', 'op log is private');
    });

    test('tombstones (v0.2): delete is idempotent, any edit of a tombstone conflicts, restore is explicit and keeps identity', () => {
      const id = EVENTS.lakeDistrict.id;
      const t = json<CalendarEvent>(as('jamie', `select public.sync_delete_event(${lit(crypto.randomUUID())}, ${lit(id)}, 1);`, { commit: true }));
      assert.ok(t.deletedAt);
      assert.equal(t.revision, 2);
      assert.equal(json<CalendarEvent>(as('sam', `select public.sync_delete_event(${lit(crypto.randomUUID())}, ${lit(id)}, 1);`, { commit: true })).revision, 2);
      fails(as('sam', `select public.sync_update_event(${lit(crypto.randomUUID())}, ${lit(id)}, ${jsonb({ title: 'x' })}, 1);`), 'SL409');
      const atTombstone = fails(as('sam', `select public.sync_update_event(${lit(crypto.randomUUID())}, ${lit(id)}, ${jsonb({ notes: 'Back on' })}, 2);`), 'SL409');
      assert.match(atTombstone.message ?? '', /event_deleted/);
      assert.ok(parseCalendarEvent(JSON.parse(atTombstone.detail!)).ok, 'conflict detail carries the tombstone');
      fails(as('sam', `select public.sync_restore_event(${lit(crypto.randomUUID())}, ${lit(id)}, 1);`), 'SL409', 'stale restore');
      fails(as('outsider', `select public.sync_restore_event(${lit(crypto.randomUUID())}, ${lit(id)}, 2);`), 'SL404', 'outsider sees nothing');
      fails(as('sam', `update public.events set deleted_at = null, title = 'sneaky', revision = 3 where id = ${lit(id)};`), 'SL422', 'a direct restore cannot edit');
      const restored = json<CalendarEvent>(as('sam', `select public.sync_restore_event(${lit(crypto.randomUUID())}, ${lit(id)}, 2);`, { commit: true }));
      assert.deepEqual([restored.id, restored.revision, restored.deletedAt, restored.title], [id, 3, undefined, EVENTS.lakeDistrict.title]);
      const notDeleted = fails(as('sam', `select public.sync_restore_event(${lit(crypto.randomUUID())}, ${lit(id)}, 3);`), 'SL409');
      assert.match(notDeleted.message ?? '', /not_deleted/);
      const edited = json<CalendarEvent>(as('sam', `select public.sync_update_event(${lit(crypto.randomUUID())}, ${lit(id)}, ${jsonb({ notes: 'Back on' })}, 3);`, { commit: true }));
      assert.equal(edited.revision, 4);
    });

    test('a batch with one failing operation changes nothing', () => {
      const seq = ok(su(`select change_seq from public.households where id = ${lit(HH.jamie)};`));
      const created = timedDraft(CAL.samWork);
      const batch = {
        batchId: crypto.randomUUID(),
        operations: [
          { op: 'create', draft: created },
          { op: 'update', id: EVENTS.samEarly.id, patch: { title: 'Early (batch)' }, expectedRevision: 1 },
          { op: 'delete', id: EVENTS.binsSeries.id, expectedRevision: 99 },
        ],
      };
      const r = fails(as('sam', `select public.sync_apply_batch(${lit(crypto.randomUUID())}, ${jsonb(batch)});`, { commit: true }), 'SL409');
      assert.equal(r.hint, 'operations.2');
      assert.equal(ok(su(`select change_seq from public.households where id = ${lit(HH.jamie)};`)), seq, 'feed did not advance');
      assert.equal(ok(su(`select count(*) from public.events where id = ${lit(created.id)};`)), '0');
      assert.equal(ok(su(`select title from public.events where id = ${lit(EVENTS.samEarly.id)};`)), 'Early');
      // Same batch without the bad operation succeeds as a whole.
      const good = { ...batch, operations: batch.operations.slice(0, 2) };
      const result = json<{ events: CalendarEvent[] }>(as('sam', `select public.sync_apply_batch(${lit(crypto.randomUUID())}, ${jsonb(good)});`, { commit: true }));
      assert.deepEqual(result.events.map((e) => e.revision), [1, 2]);
    });

    test('change feed is ordered by sequence and carries deletes as tombstones', () => {
      const p0 = json<{ cursor: string }>(as('sam', 'select public.sync_pull(0);'));
      const since = Number(p0.cursor.split(':')[1]);
      const rev = Number(ok(su(`select revision from public.events where id = ${lit(EVENTS.binsSeries.id)};`)));
      ok(as('jamie', `select public.sync_delete_event(${lit(crypto.randomUUID())}, ${lit(EVENTS.binsSeries.id)}, ${rev});`, { commit: true }));
      const p1 = json<{ cursor: string; events: CalendarEvent[] }>(as('sam', `select public.sync_pull(${since});`));
      assert.deepEqual(p1.events.map((e) => e.id), [EVENTS.binsSeries.id]);
      assert.ok(p1.events[0]!.deletedAt);
      assert.ok(Number(p1.cursor.split(':')[1]) > since);
    });
  });

  describe('pairing invites', () => {
    test('expired, self, used, third-member, already-member and unknown invites are refused', () => {
      ok(as('ava', `select public.create_household('Ava & Ben', 'Ava', 'A', 'Ava Work', '#4389EE', 'Home', '#32B99B');`, { commit: true }));
      const expired = json<{ code: string }>(as('ava', 'select public.create_invite(30);', { commit: true }));
      ok(su(`update public.invites set created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' where code_hash = sha256(convert_to(${lit(expired.code)}, 'UTF8'));`));
      const accept = (actor: Actor, code: string, commit = false) =>
        as(actor, `select public.accept_invite(${lit(code)}, ${lit(actor)}, 'X', ${lit(`${actor} Work`)}, '#A16CE5');`, { commit });
      assert.equal(fails(accept('ben', expired.code), 'SL401').message, 'invite_expired');
      const invite = json<{ code: string }>(as('ava', 'select public.create_invite();', { commit: true }));
      assert.equal(fails(accept('ava', invite.code), 'SL401').message, 'self_invite');
      assert.equal(fails(accept('outsider', invite.code), 'SL401').message, 'already_member');
      assert.equal(fails(accept('ben', 'f'.repeat(32)), 'SL401').message, 'invite_not_found');
      ok(accept('ben', invite.code, true), 'ben joins');
      assert.equal(fails(accept('cleo', invite.code), 'SL401').message, 'invite_used');
      assert.equal(fails(as('ava', 'select public.create_invite();'), 'SL401').message, 'household_not_pending');
      // A still-valid invite for a full household (inserted directly) cannot add a third member.
      const avaHousehold = ok(su(`select household_id from public.household_members where user_id = ${lit(UID.ava)};`));
      ok(su(`insert into public.invites (household_id, created_by, code_hash, expires_at) values (${lit(avaHousehold)}, ${lit(UID.ava)}, sha256(convert_to('synthetic-third-member', 'UTF8')), now() + interval '1 day');`));
      assert.equal(fails(accept('cleo', 'synthetic-third-member'), 'SL401').message, 'household_full');
      assert.equal(ok(su(`select count(*) filter (where kind = 'work') || '/' || count(*) filter (where kind = 'family') from public.calendars where household_id = ${lit(avaHousehold)};`)), '2/1');
    });
  });

  describe('schema constraints', () => {
    test('calendar shape, membership limit, timing and zone rules', () => {
      fails(su(`insert into public.calendars (household_id, kind, owner_id, name, color) values (${lit(HH.jamie)}, 'work', null, 'X', '#000000');`, false), '23514', 'work calendar needs an owner');
      fails(su(`insert into public.calendars (household_id, kind, owner_id, name, color) values (${lit(HH.jamie)}, 'family', ${lit(UID.jamie)}, 'X', '#000000');`, false), '23514', 'family calendar has no owner');
      fails(su(`insert into public.calendars (household_id, kind, owner_id, name, color) values (${lit(HH.jamie)}, 'family', null, 'Second', '#000000');`, false), '23505', 'one family calendar');
      fails(su(`insert into public.calendars (household_id, kind, owner_id, name, color) values (${lit(HH.jamie)}, 'work', ${lit(UID.jamie)}, 'Second', '#000000');`, false), '23505', 'one work calendar per owner');
      fails(su(`insert into public.calendars (household_id, kind, owner_id, name, color) values (${lit(HH.jamie)}, 'work', ${lit(UID.cleo)}, 'X', '#000000');`, false), '23503', 'owner must be a member');
      fails(su(`insert into public.household_members (household_id, user_id, display_name, initials) values (${lit(HH.jamie)}, ${lit(UID.cleo)}, 'Cleo', 'C');`, false), 'SL401', 'no third member');
      fails(su(`insert into public.households (name, status) values ('Broken', 'active');`), '23514', 'paired household shape is checked at commit');
      const direct = (extra: string, values: string) =>
        as('jamie', `insert into public.events (id, calendar_id, title, kind, timing, zone, ${extra}) values (${lit(crypto.randomUUID())}, ${lit(CAL.family)}, 'x', 'other', ${values});`);
      fails(direct('start_at, end_at', `'timed', 'Europe/London', '2026-12-10T11:00:00Z', '2026-12-10T10:00:00Z'`), '23514', 'end after start');
      fails(direct('start_date, end_date', `'all-day', 'Europe/London', '2026-12-12', '2026-12-12'`), '23514', 'exclusive all-day end');
      fails(direct('start_at, end_at, start_date, end_date', `'all-day', 'Europe/London', '2026-12-10T10:00:00Z', '2026-12-10T11:00:00Z', '2026-12-12', '2026-12-13'`), '23514', 'no mixed timing');
      fails(direct('start_at, end_at', `'timed', 'Mars/Olympus', '2026-12-10T10:00:00Z', '2026-12-10T11:00:00Z'`), 'SL422', 'IANA zone');
      fails(as('jamie', create(timedDraft(CAL.family, { recurrenceOf: { seriesId: EVENTS.samEarly.id, originalStartDate: '2026-12-01' } }))), 'SL422', 'series in same calendar');
    });
  });

  describe('contract v0.2', () => {
    test('rota rest-day markers (kind rest) are accepted and round-trip through the validators', () => {
      const marker = toDraft(MARKER_EVENTS.samRestDay, CAL.samWork);
      marker.id = crypto.randomUUID();
      const e = json<CalendarEvent>(as('sam', create(marker), { commit: true }));
      assert.equal(e.kind, 'rest');
      assert.ok(parseCalendarEvent(e).ok);
      fails(as('jamie', create({ ...marker, id: crypto.randomUUID() })), '42501', 'still owner-only');
      fails(as('sam', create({ ...marker, id: crypto.randomUUID(), kind: 'nap' })), '23514', 'unknown kinds stay refused');
    });

    test(`null clears optional fields: ${SCENARIOS.clearOptionalField}`, () => {
      const d = timedDraft(CAL.family, { location: 'Park', notes: 'Bring a ball', breakMinutes: 10 });
      ok(as('jamie', create(d), { commit: true }));
      const e = json<CalendarEvent>(as('jamie', `select public.sync_update_event(${lit(crypto.randomUUID())}, ${lit(d.id)}, ${jsonb({ location: null, breakMinutes: null })}, 1);`, { commit: true }));
      assert.ok(!('location' in e) && !('breakMinutes' in e));
      assert.equal(e.notes, 'Bring a ball', 'absent keys are unchanged');
      fails(as('jamie', `select public.sync_update_event(${lit(crypto.randomUUID())}, ${lit(d.id)}, ${jsonb({ title: null })}, 2);`), 'SL422');
    });

    test(`batch restore keeps identity: ${SCENARIOS.restoreKeepsIdentity}`, () => {
      const d = timedDraft(CAL.family, { title: 'Dinner (batch restore)' });
      ok(as('jamie', create(d), { commit: true }));
      ok(as('jamie', `select public.sync_delete_event(${lit(crypto.randomUUID())}, ${lit(d.id)}, 1);`, { commit: true }));
      const batch = { batchId: crypto.randomUUID(), operations: [{ op: 'restore', id: d.id, expectedRevision: 2 }, { op: 'update', id: d.id, patch: { notes: 'Back on' }, expectedRevision: 3 }] };
      const r = json<{ events: CalendarEvent[] }>(as('sam', `select public.sync_apply_batch(${lit(crypto.randomUUID())}, ${jsonb(batch)});`, { commit: true }));
      assert.deepEqual(r.events.map((e) => [e.id, e.revision, e.deletedAt]), [[d.id, 3, undefined], [d.id, 4, undefined]]);
      assert.equal(ok(su(`select count(*) from public.events where title = 'Dinner (batch restore)';`)), '1', 'no copy was created');
    });

    test('SL-DATA-001: a tombstone keeps every field and restore (RPC and batch) brings every field back', () => {
      const content = (e: CalendarEvent) => {
        const { revision: _r, updatedAt: _u, updatedBy: _b, deletedAt: _d, ...rest } = e as CalendarEvent & Record<string, unknown>;
        return rest;
      };
      const full = timedDraft(CAL.family, {
        title: 'Swimming (SQL synthetic)',
        kind: 'social',
        location: 'Pool 2 (synthetic)',
        notes: 'Goggles and towel (synthetic)',
        breakMinutes: 5,
        shiftCode: 'SW',
        recurrence: { freq: 'weekly', interval: 1, byWeekday: ['TU', 'TH'], until: '2027-03-30', exceptions: ['2027-01-12'] },
        source: { type: 'rota-import', importBatchId: crypto.randomUUID(), sourceFingerprint: 'synthetic-fingerprint-0001' },
      });
      const created = json<CalendarEvent>(as('jamie', create(full), { commit: true }));
      const tomb = json<CalendarEvent>(as('sam', `select public.sync_delete_event(${lit(crypto.randomUUID())}, ${lit(full.id)}, 1);`, { commit: true }));
      assert.ok(tomb.deletedAt);
      assert.deepEqual(content(tomb), content(created), 'tombstone keeps every field');
      const restored = json<CalendarEvent>(as('jamie', `select public.sync_restore_event(${lit(crypto.randomUUID())}, ${lit(full.id)}, 2);`, { commit: true }));
      assert.deepEqual(content(restored), content(created), 'RPC restore');

      ok(as('jamie', `select public.sync_delete_event(${lit(crypto.randomUUID())}, ${lit(full.id)}, 3);`, { commit: true }));
      const batch = { batchId: crypto.randomUUID(), operations: [{ op: 'restore', id: full.id, expectedRevision: 4 }] };
      const r = json<{ events: CalendarEvent[] }>(as('sam', `select public.sync_apply_batch(${lit(crypto.randomUUID())}, ${jsonb(batch)});`, { commit: true }));
      assert.deepEqual(r.events.map(content), [content(created)], 'batch restore');
      assert.equal(r.events[0]!.revision, 5);
    });

    test('calendar rename: either partner for Family, owner only for work, revision-checked (RPC and direct)', () => {
      const rename = (actor: Actor, id: string, name: string, revision: number, commit = false) =>
        as(actor, `select public.sync_update_calendar(${lit(crypto.randomUUID())}, ${lit(id)}, ${jsonb({ name })}, ${revision});`, { commit });
      const fam = json<{ name: string; revision: number; kind: string; ownerId: null }>(rename('sam', CAL.family, 'Home', 1, true));
      assert.deepEqual([fam.name, fam.revision], ['Home', 2]);
      assert.ok(parseCalendar(fam).ok);
      const stale = fails(rename('jamie', CAL.family, 'Ours', 1), 'SL409');
      assert.equal((JSON.parse(stale.detail!) as { name: string }).name, 'Home');
      fails(rename('jamie', CAL.samWork, 'Mine', 1), '42501', 'not the owner');
      fails(rename('outsider', CAL.family, 'x', 2), 'SL404', 'outsider sees nothing');
      ok(rename('sam', CAL.samWork, 'Sam Rota', 1));
      fails(as('jamie', `select public.sync_update_calendar(${lit(crypto.randomUUID())}, ${lit(CAL.family)}, ${jsonb({ name: 'x', color: '#000000' })}, 2);`), 'SL422', 'name only');
      fails(as('jamie', `update public.calendars set name = 'Direct' where id = ${lit(CAL.family)};`), 'SL409', 'direct write must bump the revision');
      assert.equal(ok(as('jamie', `update public.calendars set name = 'Direct', revision = revision + 1 where id = ${lit(CAL.samWork)} returning id;`)), '', 'RLS hides another owner’s work calendar from updates');
      fails(as('jamie', `update public.calendars set color = '#000000', revision = revision + 1 where id = ${lit(CAL.family)};`), '42501', 'colour is not client-writable');
    });

    test('paged change feed: hasMore pages cover exactly what sync_pull returns', () => {
      const all = json<{ cursor: string; events: CalendarEvent[]; calendars: unknown[] }>(as('sam', 'select public.sync_pull(0);'));
      const seen: string[] = [];
      let since = 0;
      let pages = 0;
      for (;;) {
        const page = json<{ cursor: string; hasMore?: boolean; events: CalendarEvent[]; calendars: { id: string }[] }>(as('sam', `select public.sync_pull_page(${since}, 4);`));
        pages++;
        assert.ok(page.events.length + page.calendars.length <= 4);
        for (const e of page.events) assert.ok(parseCalendarEvent(e).ok);
        for (const c of page.calendars) assert.ok(parseCalendar(c).ok, 'family calendar keeps ownerId: null');
        seen.push(...page.events.map((e) => e.id), ...page.calendars.map((c) => c.id));
        since = Number(page.cursor.split(':')[1]);
        if (!page.hasMore) {
          assert.equal(page.cursor, all.cursor);
          break;
        }
      }
      assert.ok(pages > 1);
      assert.equal(seen.length, all.events.length + all.calendars.length);
    });
  });

  describe('contract v0.3, ADR-021 retention and ADR-020 session tables (0003)', () => {
    const upd = (id: string, patch: unknown, rev: number) => `select public.sync_update_event(${lit(crypto.randomUUID())}, ${lit(id)}, ${jsonb(patch)}, ${rev});`;
    const del = (id: string, rev: number) => `select public.sync_delete_event(${lit(crypto.randomUUID())}, ${lit(id)}, ${rev});`;
    const restore = (id: string, rev: number) => `select public.sync_restore_event(${lit(crypto.randomUUID())}, ${lit(id)}, ${rev});`;
    /** Ages a tombstone without touching its revision or feed position (triggers off, superuser only). */
    const age = (id: string, days: number) =>
      ok(su(`set local session_replication_role = replica;\nupdate public.events set deleted_at = now() - make_interval(days => ${days}) where id = ${lit(id)} and deleted_at is not null;`), 'age tombstone');
    const seqOf = (id: string) => Number(ok(su(`select change_seq from public.events where id = ${lit(id)};`)));
    const purgedSeq = () => Number(ok(su(`select purged_seq from public.households where id = ${lit(HH.jamie)};`)));

    test('leaveCoversWork is stored, kept false, cleared with null, typed, kept by a tombstone and restored (RPC, batch and direct)', () => {
      const leave = {
        id: crypto.randomUUID(),
        calendarId: CAL.samWork,
        title: 'Annual leave (synthetic)',
        kind: 'leave',
        timing: 'all-day',
        startDate: '2027-03-01',
        endDate: '2027-03-04',
        zone: 'Europe/London',
        leaveCoversWork: true,
        source: { type: 'ics-import', importBatchId: crypto.randomUUID(), sourceFingerprint: 'synthetic-ics-0001' },
      };
      const created = json<CalendarEvent>(as('sam', create(leave), { commit: true }));
      assert.equal(created.leaveCoversWork, true);
      assert.equal(created.source?.type, 'ics-import');
      assert.ok(parseCalendarEvent(created).ok);
      assert.equal(ok(su(`select leave_covers_work from public.events where id = ${lit(leave.id)};`)), 't');

      const off = json<CalendarEvent>(as('sam', upd(leave.id, { leaveCoversWork: false }, 1), { commit: true }));
      assert.equal(off.leaveCoversWork, false, 'false is stored and returned, not dropped');
      assert.ok(parseCalendarEvent(off).ok);
      fails(as('sam', upd(leave.id, { leaveCoversWork: 'yes' }, 2)), 'SL422', 'wrong JSON type');
      fails(as('sam', create({ ...leave, id: crypto.randomUUID(), leaveCoversWork: null })), 'SL422', 'a draft cannot send null');
      const cleared = json<CalendarEvent>(as('sam', upd(leave.id, { leaveCoversWork: null }, 2), { commit: true }));
      assert.ok(!('leaveCoversWork' in cleared), 'null clears it');
      assert.equal(ok(su(`select leave_covers_work is null from public.events where id = ${lit(leave.id)};`)), 't');

      // Direct table writes use the new column grant (revision rule still applies).
      assert.equal(ok(as('sam', `update public.events set leave_covers_work = true, revision = revision + 1 where id = ${lit(leave.id)} returning leave_covers_work;`, { commit: true })), 't');
      fails(as('jamie', `update public.events set leave_covers_work = false where id = ${lit(EVENTS.familyDinner.id)};`), 'SL409', 'revision rule');

      // A tombstone keeps it; restore (RPC and batch) brings it back; a restore cannot change it.
      const tomb = json<CalendarEvent>(as('sam', del(leave.id, 4), { commit: true }));
      assert.equal(tomb.leaveCoversWork, true);
      fails(as('sam', `update public.events set deleted_at = null, leave_covers_work = false, revision = 6 where id = ${lit(leave.id)};`), 'SL422', 'restore cannot change it');
      const back = json<CalendarEvent>(as('sam', restore(leave.id, 5), { commit: true }));
      assert.equal(back.leaveCoversWork, true);
      ok(as('sam', del(leave.id, 6), { commit: true }));
      const batch = { batchId: crypto.randomUUID(), operations: [{ op: 'restore', id: leave.id, expectedRevision: 7 }, { op: 'update', id: leave.id, patch: { leaveCoversWork: false }, expectedRevision: 8 }] };
      const r = json<{ events: CalendarEvent[] }>(as('sam', `select public.sync_apply_batch(${lit(crypto.randomUUID())}, ${jsonb(batch)});`, { commit: true }));
      assert.deepEqual(r.events.map((e) => [e.revision, e.leaveCoversWork]), [[8, true], [9, false]]);

      // It syncs: the partner's pull carries it.
      const pull = json<{ events: CalendarEvent[] }>(as('jamie', 'select public.sync_pull(0);'));
      assert.equal(pull.events.find((e) => e.id === leave.id)?.leaveCoversWork, false);
    });

    test("EventSource: 'ics-import' is accepted; unknown types and keys are refused (RPC and direct)", () => {
      const ics = json<CalendarEvent>(as('jamie', create(timedDraft(CAL.family, { source: { type: 'ics-import' } })), { commit: true }));
      assert.deepEqual(ics.source, { type: 'ics-import' });
      for (const source of [{ type: 'csv-import' }, { type: 'ics-import', extra: 1 }, { importBatchId: crypto.randomUUID() }, { type: 3 }]) {
        fails(as('jamie', create(timedDraft(CAL.family, { source }))), '23514', JSON.stringify(source));
      }
      fails(as('jamie', upd(ics.id, { source: { type: 'scan' } }, 1)), '23514', 'patch');
      fails(
        as('jamie', `insert into public.events (id, calendar_id, title, kind, timing, start_at, end_at, zone, source) values (${lit(crypto.randomUUID())}, ${lit(CAL.family)}, 'x', 'other', 'timed', '2026-12-10T10:00:00Z', '2026-12-10T11:00:00Z', 'Europe/London', '{"type":"other"}');`),
        '23514',
        'direct insert',
      );
      assert.equal(ok(su(`select convalidated from pg_constraint where conname = 'events_source_shape';`)), 't', 'validated against existing rows');
    });

    test('retention: old tombstones are purged to ID-only markers; restore_expired, id_in_use and cursor_expired; recent tombstones stay', () => {
      assert.deepEqual(json(as('sam', 'select public.sync_retention();')), { deletedEventDays: 30 });
      const before = json<{ cursor: string }>(as('sam', 'select public.sync_pull(0);'));
      const oldCursor = Number(before.cursor.split(':')[1]);
      const old = timedDraft(CAL.family, { title: 'Old dinner (synthetic)', notes: 'gone after purge' });
      const recent = timedDraft(CAL.family, { title: 'Recent dinner (synthetic)' });
      const series = timedDraft(CAL.family, { title: 'Old series (synthetic)', recurrence: { freq: 'weekly', interval: 1 } });
      const override = timedDraft(CAL.family, { title: 'Override (synthetic)', recurrenceOf: { seriesId: series.id, originalStartDate: '2026-12-10' } });
      for (const d of [old, recent, series, override]) ok(as('jamie', create(d), { commit: true }));
      for (const d of [old, recent, series]) ok(as('jamie', del(d.id, 1), { commit: true }));
      age(old.id, 31);
      age(series.id, 40);
      age(recent.id, 29);
      const oldSeq = seqOf(old.id);

      fails(as('jamie', 'select public.sl_maintenance();'), '42501', 'clients cannot purge');
      fails(as('jamie', 'select public.sl_purge_tombstones();'), '42501', 'clients cannot purge');
      fails(as(null, 'select public.sl_purge_tombstones();', { role: 'anon' }), '42501', 'anon cannot purge');
      const result = json<{ tombstones: number; families: number }>(su('select public.sl_maintenance();'));
      assert.equal(result.tombstones, 1, 'only the old, unreferenced tombstone');
      assert.equal(ok(su(`select count(*) from public.events where id = ${lit(old.id)};`)), '0', 'row removed');
      assert.equal(ok(su(`select count(*) from public.events where id in (${lit(recent.id)}, ${lit(series.id)});`)), '2', 'recent and still-referenced tombstones stay');
      assert.equal(ok(su(`select household_id from public.purged_events where id = ${lit(old.id)};`)), HH.jamie, 'ID-only marker');
      assert.deepEqual(
        ok(su(`select column_name from information_schema.columns where table_schema = 'public' and table_name = 'purged_events' order by ordinal_position;`)).split('\n'),
        ['id', 'household_id', 'purged_at'],
        'no content columns',
      );
      assert.equal(purgedSeq(), oldSeq);

      // Restore, update, delete and batch: restore_expired (not found) for the household; plain not-found for outsiders.
      for (const [label, sql] of [
        ['restore', restore(old.id, 2)],
        ['update', upd(old.id, { title: 'x' }, 2)],
        ['delete', del(old.id, 2)],
        ['batch', `select public.sync_apply_batch(${lit(crypto.randomUUID())}, ${jsonb({ batchId: crypto.randomUUID(), operations: [{ op: 'restore', id: old.id, expectedRevision: 2 }] })});`],
      ] as const) {
        const r = fails(as('sam', sql), 'SL404', label);
        assert.match(r.message ?? '', /restore_expired/, label);
      }
      assert.doesNotMatch(fails(as('outsider', restore(old.id, 2)), 'SL404').message ?? '', /restore_expired/, 'no oracle for outsiders');

      // The purged ID never comes back.
      assert.match(fails(as('jamie', create(old)), 'SL422', 'create').message ?? '', /id_in_use/);
      fails(as('jamie', `insert into public.events (id, calendar_id, title, kind, timing, start_at, end_at, zone) values (${lit(old.id)}, ${lit(CAL.family)}, 'x', 'other', 'timed', '2026-12-10T10:00:00Z', '2026-12-10T11:00:00Z', 'Europe/London');`), 'SL422', 'direct insert');

      // A cursor from before the purge must re-pull from 0; a full pull omits the purged event.
      for (const fn of [`sync_pull(${oldCursor})`, `sync_pull_page(${oldCursor}, 50)`]) {
        const r = fails(as('sam', `select public.${fn};`), 'SL422', fn);
        assert.match(r.message ?? '', /cursor_expired/);
        assert.equal(r.hint, 'cursor');
      }
      const full = json<{ cursor: string; events: CalendarEvent[] }>(as('sam', 'select public.sync_pull(0);'));
      assert.equal(full.events.some((e) => e.id === old.id), false, 'never resurrected');
      assert.ok(full.events.some((e) => e.id === recent.id && e.deletedAt), 'recent tombstone still synced');
      json(as('sam', `select public.sync_pull(${full.cursor.split(':')[1]});`), 'a current cursor works');
      json(as('sam', `select public.sync_pull(${purgedSeq()});`), 'a cursor at purged_seq works');

      // Recent tombstone is still restorable; once the override goes too, the series can be purged.
      ok(as('jamie', restore(recent.id, 2), { commit: true }));
      ok(as('jamie', del(override.id, 1), { commit: true }));
      age(override.id, 35);
      assert.equal(json<number>(su('select public.sl_purge_tombstones();')), 2, 'series and override together');
      assert.equal(ok(su(`select count(*) from public.purged_events where id in (${lit(series.id)}, ${lit(override.id)});`)), '2');
    });

    test('retention settings, markers and purged_seq are not client-accessible; the period is bounded', () => {
      for (const sql of [
        'select count(*) from public.purged_events;',
        'select count(*) from public.sync_settings;',
        'update public.sync_settings set deleted_event_retention_days = 7;',
        `insert into public.purged_events (id, household_id) values (${lit(crypto.randomUUID())}, ${lit(HH.jamie)});`,
        `update public.households set purged_seq = 0 where id = ${lit(HH.jamie)};`,
        `select public.sl_revoke_session_families(${lit(UID.sam)}, 'signed_out');`,
      ]) {
        fails(as('jamie', sql), '42501', sql);
      }
      fails(su('update public.sync_settings set deleted_event_retention_days = 6;', false), '23514', 'below 7 days');
      fails(su('update public.sync_settings set deleted_event_retention_days = 366;', false), '23514', 'above 365 days');
      fails(su('insert into public.sync_settings (singleton) values (false);', false), '23514', 'one settings row');
      assert.deepEqual(json(as('jamie', 'select public.sync_retention();')), { deletedEventDays: 30 });
      fails(as(null, 'select public.sync_retention();'), '42501', 'needs a signed-in user');
    });

    test('session_families and refresh_tokens: RLS on, no client access, constraints, cascade and housekeeping', () => {
      assert.equal(ok(su(`select string_agg(relname || ':' || relrowsecurity, ',' order by relname) from pg_class where relname in ('session_families', 'refresh_tokens', 'purged_events', 'sync_settings') and relnamespace = 'public'::regnamespace;`)), 'purged_events:true,refresh_tokens:true,session_families:true,sync_settings:true');
      const thumb = 'A'.repeat(43);
      const family = (user: string, extra = '') =>
        `insert into public.session_families (user_id, idle_expires_at, absolute_expires_at, persistent, device_key_thumbprint${extra ? ', revoked_at, revoked_reason' : ''}) values (${lit(user)}, now() + interval '14 days', now() + interval '30 days', true, ${lit(thumb)}${extra}) returning id;`;
      for (const actor of ['jamie', 'sam'] as const) {
        for (const sql of [
          'select count(*) from public.session_families;',
          'select count(*) from public.refresh_tokens;',
          family(UID[actor]),
          `insert into public.refresh_tokens (token_hash, family_id, generation) values (${lit('0'.repeat(64))}, ${lit(crypto.randomUUID())}, 1);`,
          `update public.session_families set revoked_at = null where user_id = ${lit(UID[actor])};`,
          'delete from public.refresh_tokens;',
        ]) {
          fails(as(actor, sql), '42501', `${actor}: ${sql}`);
        }
      }
      fails(as(null, 'select count(*) from public.session_families;', { role: 'anon' }), '42501', 'anon');
      fails(su(family(UID.jamie).replace(lit(thumb), lit('short')), false), '23514', 'thumbprint shape');
      fails(su(family(UID.jamie, `, now(), 'because'`), false), '23514', 'known revocation reasons');
      fails(su(family(UID.jamie, `, now(), null`), false), '23514', 'revoked_at and reason together');
      fails(su(`insert into public.refresh_tokens (token_hash, family_id, generation) values ('not-a-hash', ${lit(crypto.randomUUID())}, 1);`, false), '23514', 'token hash shape');

      // Housekeeping: an expired family and its tokens go; a live one stays.
      const live = ok(su(family(UID.jamie)));
      const expired = ok(su(`insert into public.session_families (user_id, created_at, last_used_at, idle_expires_at, absolute_expires_at, persistent, device_key_thumbprint) values (${lit(UID.jamie)}, now() - interval '40 days', now() - interval '20 days', now() - interval '6 days', now() - interval '2 days', true, ${lit(thumb)}) returning id;`));
      ok(su(`insert into public.refresh_tokens (token_hash, family_id, generation) values (${lit('a'.repeat(64))}, ${lit(expired)}, 1), (${lit('b'.repeat(64))}, ${lit(live)}, 1);`));
      assert.equal(json<{ families: number }>(su('select public.sl_maintenance();')).families, 1);
      assert.equal(ok(su(`select string_agg(token_hash, ',') from public.refresh_tokens;`)), 'b'.repeat(64), 'tokens cascade with their family');
      ok(su(`delete from public.session_families where id = ${lit(live)};`));
      assert.equal(ok(su('select count(*) from public.refresh_tokens;')), '0');
    });
  });

  describe('revocation stops future access', () => {
    test('a removed partner and a leaver lose access immediately; the remaining partner keeps it', () => {
      // ADR-020: their session families are revoked too; the remaining partner's are not.
      const seedFamily = (user: string) =>
        ok(su(`insert into public.session_families (user_id, idle_expires_at, absolute_expires_at, persistent, device_key_thumbprint) values (${lit(user)}, now() + interval '14 days', now() + interval '30 days', true, ${lit('B'.repeat(43))}) returning id;`));
      const families = { jamie: seedFamily(UID.jamie), sam: seedFamily(UID.sam), ava: seedFamily(UID.ava), samOld: seedFamily(UID.sam) };
      ok(su(`update public.session_families set revoked_at = now() - interval '1 hour', revoked_reason = 'signed_out' where id = ${lit(families.samOld)};`));
      ok(as('jamie', 'select public.remove_partner();', { commit: true }));
      assert.equal(ok(as('sam', 'select count(*) from public.events;')), '0');
      assert.equal(ok(as('sam', 'select count(*) from public.calendars;')), '0');
      fails(as('sam', 'select public.sync_pull(0);'), '42501', 'pull');
      fails(as('sam', create(timedDraft(CAL.family))), '42501', 'create');
      fails(as('sam', `insert into public.events (id, calendar_id, title, kind, timing, start_at, end_at, zone) values (${lit(crypto.randomUUID())}, ${lit(CAL.samWork)}, 'x', 'other', 'timed', '2026-12-10T10:00:00Z', '2026-12-10T11:00:00Z', 'Europe/London');`), '42501', 'direct insert');
      assert.ok(Number(ok(as('jamie', `select count(*) from public.events where calendar_id = ${lit(CAL.samWork)};`))) > 0, 'history stays readable');
      fails(as('jamie', create(timedDraft(CAL.samWork))), '42501', 'nobody writes the removed partner’s calendar');
      fails(as('jamie', 'select public.create_invite();'), 'SL401', 'no replacement member');
      ok(as('ava', 'select public.leave_household();', { commit: true }));
      assert.equal(ok(as('ava', 'select count(*) from public.events;')), '0');
      const state = (id: string) => ok(su(`select coalesce(revoked_reason, 'live') from public.session_families where id = ${lit(id)};`));
      assert.deepEqual(
        [state(families.jamie), state(families.sam), state(families.ava), state(families.samOld)],
        ['live', 'membership_revoked', 'membership_revoked', 'signed_out'],
        'removed partner and leaver lose their sessions; an earlier reason is kept',
      );
    });
  });
});
