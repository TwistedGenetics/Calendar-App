-- 0003: contract v0.3, ADR-020 sessions and ADR-021 retention for the PostgreSQL/RLS
-- backend (draft, not provisioned). Same rules as the shared core in packages/sync.
--
-- Additive and non-destructive: the migration itself changes and removes no row.
-- It adds columns, tables, one CHECK constraint and functions, and replaces
-- functions. The CHECK is validated only if every existing row passes; otherwise it
-- stays NOT VALID (enforced for new writes, old rows kept as they are) with a NOTICE.
-- Purging old tombstones happens only when the operator calls sl_maintenance().
--
--  1. leaveCoversWork (v0.3): nullable boolean column. Stored, cleared with null,
--     returned, kept by a tombstone and brought back by restore like the other
--     optional fields (column grants added for direct writes).
--  2. EventSource type 'ics-import' (v0.3): the source must be one of manual,
--     rota-import or ics-import, with known keys only.
--  3. ADR-021 retention: settings row (default 30 days, 7-365), ID-only purged_events
--     markers and households.purged_seq. sl_maintenance() (operator only) purges
--     tombstones older than the period. Restore, update or delete of a purged event
--     raises restore_expired (SL404); creating with a purged ID raises id_in_use
--     (SL422); a pull with a cursor older than the last purge raises cursor_expired
--     (SL422, HINT cursor) so the client re-pulls from 0. sync_retention() tells a
--     client the period.
--  4. ADR-020 sessions: session_families and refresh_tokens for a token-issuing
--     server on PostgreSQL. RLS on, no policies, no grants: clients can neither read
--     nor write them. leave_household() and remove_partner() revoke the affected
--     user's families (membership_revoked); sl_maintenance() removes expired ones.

-- 1 ------------------------------------------------------------------------------
alter table public.events add column leave_covers_work boolean;

grant insert (leave_covers_work), update (leave_covers_work) on public.events to authenticated;

create or replace function public.sl_event_json(e public.events) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', e.id, 'householdId', e.household_id, 'calendarId', e.calendar_id,
    'title', e.title, 'kind', e.kind, 'timing', e.timing,
    'start', public.sl_iso(e.start_at), 'end', public.sl_iso(e.end_at),
    'startDate', to_char(e.start_date, 'YYYY-MM-DD'), 'endDate', to_char(e.end_date, 'YYYY-MM-DD'),
    'zone', e.zone, 'location', e.location, 'notes', e.notes, 'breakMinutes', e.break_minutes,
    'shiftCode', e.shift_code, 'recurrence', e.recurrence, 'recurrenceOf', e.recurrence_of, 'source', e.source,
    'leaveCoversWork', e.leave_covers_work,
    'revision', e.revision, 'createdBy', e.created_by, 'updatedBy', e.updated_by,
    'createdAt', public.sl_iso(e.created_at), 'updatedAt', public.sl_iso(e.updated_at),
    'deletedAt', public.sl_iso(e.deleted_at)
  ))
$$;

create or replace function public.sl_check_types(p_obj jsonb, p_allow_null boolean) returns void
language plpgsql immutable set search_path = ''
as $$
declare
  r record;
begin
  for r in select key, jsonb_typeof(value) as t from jsonb_each(p_obj) loop
    if r.t = 'null' then
      if not p_allow_null then
        raise exception 'field % cannot be null', r.key using errcode = 'SL422';
      end if;
      continue;
    end if;
    if (r.key in ('id', 'calendarId', 'title', 'kind', 'location', 'notes', 'shiftCode', 'zone', 'timing',
                  'start', 'end', 'startDate', 'endDate') and r.t <> 'string')
       or (r.key = 'breakMinutes' and r.t <> 'number')
       or (r.key = 'leaveCoversWork' and r.t <> 'boolean')
       or (r.key in ('recurrence', 'recurrenceOf', 'source') and r.t <> 'object') then
      raise exception 'field % has the wrong type', r.key using errcode = 'SL422';
    end if;
  end loop;
end;
$$;

create or replace function public.sl_insert_event(p_draft jsonb) returns public.events
language plpgsql security invoker set search_path = ''
as $$
declare
  v_row public.events;
  v_id uuid;
begin
  perform public.sl_check_keys(p_draft,
    array['id', 'calendarId', 'title', 'kind', 'location', 'notes', 'breakMinutes', 'shiftCode', 'recurrence',
          'recurrenceOf', 'source', 'leaveCoversWork', 'zone', 'timing', 'start', 'end', 'startDate', 'endDate'], 'Event draft');
  perform public.sl_check_types(p_draft, false);
  if (p_draft ->> 'timing' = 'timed' and (p_draft ? 'startDate' or p_draft ? 'endDate'))
     or (p_draft ->> 'timing' = 'all-day' and (p_draft ? 'start' or p_draft ? 'end')) then
    raise exception 'timing fields do not match the timing kind' using errcode = 'SL422';
  end if;
  v_id := (p_draft ->> 'id')::uuid;
  select * into v_row from public.events where id = v_id;
  if found then
    raise exception 'an event with this ID already exists' using errcode = 'SL409', detail = public.sl_event_json(v_row)::text;
  end if;
  -- A purged ID is refused by the events trigger (id_in_use), for RPCs and direct inserts alike.
  insert into public.events (id, calendar_id, title, kind, timing, start_at, end_at, start_date, end_date, zone,
                             location, notes, break_minutes, shift_code, recurrence, recurrence_of, source, leave_covers_work)
  values (v_id, (p_draft ->> 'calendarId')::uuid, p_draft ->> 'title', p_draft ->> 'kind', p_draft ->> 'timing',
          public.sl_instant(p_draft ->> 'start'), public.sl_instant(p_draft ->> 'end'),
          public.sl_date(p_draft ->> 'startDate'), public.sl_date(p_draft ->> 'endDate'), p_draft ->> 'zone',
          p_draft ->> 'location', p_draft ->> 'notes', (p_draft ->> 'breakMinutes')::integer, p_draft ->> 'shiftCode',
          p_draft -> 'recurrence', p_draft -> 'recurrenceOf', p_draft -> 'source', (p_draft ->> 'leaveCoversWork')::boolean)
  returning * into v_row;
  return v_row;
end;
$$;

create or replace function public.sl_update_event(p_id uuid, p_patch jsonb, p_expected integer) returns public.events
language plpgsql security invoker set search_path = ''
as $$
declare
  v_cur public.events;
  v_row public.events;
  v_timing text;
  v_switch boolean;
  v_bad text;
begin
  perform public.sl_check_keys(p_patch,
    array['title', 'kind', 'location', 'notes', 'breakMinutes', 'shiftCode', 'recurrence', 'recurrenceOf', 'source',
          'leaveCoversWork', 'zone', 'timing', 'start', 'end', 'startDate', 'endDate'], 'Patch');
  if p_patch = '{}'::jsonb then
    raise exception 'patch has no changes' using errcode = 'SL422';
  end if;
  perform public.sl_check_types(p_patch, true);
  select string_agg(key, ', ') into v_bad from jsonb_each(p_patch)
  where jsonb_typeof(value) = 'null'
    and key not in ('location', 'notes', 'breakMinutes', 'shiftCode', 'recurrence', 'recurrenceOf', 'source', 'leaveCoversWork');
  if v_bad is not null then
    raise exception 'required fields cannot be cleared: %', v_bad using errcode = 'SL422';
  end if;
  v_cur := public.sl_writable_event(p_id, null);
  if v_cur.deleted_at is not null then
    raise exception 'event_deleted: restore it first' using errcode = 'SL409', detail = public.sl_event_json(v_cur)::text;
  end if;
  if v_cur.revision <> p_expected then
    raise exception 'revision conflict' using errcode = 'SL409', detail = public.sl_event_json(v_cur)::text;
  end if;
  v_timing := coalesce(p_patch ->> 'timing', v_cur.timing);
  v_switch := v_timing <> v_cur.timing;
  update public.events set
    title = case when p_patch ? 'title' then p_patch ->> 'title' else title end,
    kind = case when p_patch ? 'kind' then p_patch ->> 'kind' else kind end,
    timing = v_timing,
    start_at = case when p_patch ? 'start' then public.sl_instant(p_patch ->> 'start') when v_switch then null else start_at end,
    end_at = case when p_patch ? 'end' then public.sl_instant(p_patch ->> 'end') when v_switch then null else end_at end,
    start_date = case when p_patch ? 'startDate' then public.sl_date(p_patch ->> 'startDate') when v_switch then null else start_date end,
    end_date = case when p_patch ? 'endDate' then public.sl_date(p_patch ->> 'endDate') when v_switch then null else end_date end,
    zone = case when p_patch ? 'zone' then p_patch ->> 'zone' else zone end,
    location = case when p_patch ? 'location' then p_patch ->> 'location' else location end,
    notes = case when p_patch ? 'notes' then p_patch ->> 'notes' else notes end,
    break_minutes = case when p_patch ? 'breakMinutes' then (p_patch ->> 'breakMinutes')::integer else break_minutes end,
    shift_code = case when p_patch ? 'shiftCode' then p_patch ->> 'shiftCode' else shift_code end,
    recurrence = case when p_patch ? 'recurrence' then nullif(p_patch -> 'recurrence', 'null'::jsonb) else recurrence end,
    recurrence_of = case when p_patch ? 'recurrenceOf' then nullif(p_patch -> 'recurrenceOf', 'null'::jsonb) else recurrence_of end,
    source = case when p_patch ? 'source' then nullif(p_patch -> 'source', 'null'::jsonb) else source end,
    leave_covers_work = case when p_patch ? 'leaveCoversWork' then (p_patch ->> 'leaveCoversWork')::boolean else leave_covers_work end,
    revision = v_cur.revision + 1
  where id = p_id
  returning * into v_row;
  return v_row;
end;
$$;

-- 2 ------------------------------------------------------------------------------
-- coalesce: a CHECK that evaluates to NULL passes, so a missing type must be false.
alter table public.events add constraint events_source_shape check (
  source is null or coalesce(
    jsonb_typeof(source -> 'type') = 'string'
    and source ->> 'type' in ('manual', 'rota-import', 'ics-import')
    and (source - array['type', 'importBatchId', 'sourceFingerprint']) = '{}'::jsonb,
    false)
) not valid;

do $$
begin
  alter table public.events validate constraint events_source_shape;
exception when check_violation then
  raise notice 'events_source_shape left NOT VALID: some existing rows have another source shape; they are kept unchanged and new writes are checked';
end;
$$;

-- 3 ------------------------------------------------------------------------------
create table public.sync_settings (
  singleton boolean primary key default true check (singleton),
  deleted_event_retention_days integer not null default 30 check (deleted_event_retention_days between 7 and 365)
);
insert into public.sync_settings default values;

alter table public.households add column purged_seq bigint not null default 0 check (purged_seq >= 0);

-- ID only: no title, time or any other content survives the purge.
create table public.purged_events (
  id uuid primary key,
  household_id uuid not null references public.households (id),
  purged_at timestamptz not null default now()
);

alter table public.sync_settings enable row level security;
alter table public.purged_events enable row level security;
revoke all on public.sync_settings, public.purged_events from public, anon, authenticated;

create function public.sl_retention_days() returns integer
language sql stable security definer set search_path = ''
as $$
  select coalesce((select s.deleted_event_retention_days from public.sync_settings s where s.singleton), 30)
$$;

-- Whether p_id was purged from the caller's household (the caller could see it before).
create function public.sl_purged_here(p_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.purged_events p where p.id = p_id and p.household_id = public.current_household())
$$;

create or replace function public.sl_writable_event(p_id uuid, p_expected integer) returns public.events
language plpgsql security invoker set search_path = ''
as $$
declare
  v_row public.events;
begin
  select * into v_row from public.events where id = p_id;
  if not found then
    if public.sl_purged_here(p_id) then
      raise exception 'restore_expired: this event was deleted more than % days ago and can no longer be restored', public.sl_retention_days()
        using errcode = 'SL404';
    end if;
    raise exception 'event not found' using errcode = 'SL404';
  end if;
  if not public.can_write_calendar(v_row.calendar_id) then
    raise exception 'permission denied for this calendar' using errcode = '42501';
  end if;
  if p_expected is not null and v_row.revision <> p_expected and v_row.deleted_at is null then
    raise exception 'revision conflict' using errcode = 'SL409', detail = public.sl_event_json(v_row)::text;
  end if;
  return v_row;
end;
$$;

-- Same as 0002, plus: a purged ID cannot come back (id_in_use), and a restore
-- cannot change leave_covers_work either.
create or replace function public.sl_events_before_write() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_household uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    select c.household_id into v_household from public.calendars c where c.id = new.calendar_id;
    if v_household is null then
      raise exception 'calendar not found' using errcode = 'SL404';
    end if;
    if exists (select 1 from public.purged_events p where p.id = new.id) then
      raise exception 'id_in_use: event ID is already in use' using errcode = 'SL422', hint = 'id';
    end if;
    new.household_id := v_household;
    new.created_by := v_uid;
    new.updated_by := v_uid;
    new.revision := 1;
    new.created_at := now();
    new.updated_at := now();
    new.deleted_at := null;
  else
    if new.id <> old.id or new.household_id <> old.household_id or new.calendar_id <> old.calendar_id
       or new.created_by <> old.created_by or new.created_at <> old.created_at then
      raise exception 'event identity, calendar and author are immutable' using errcode = 'SL422';
    end if;
    if new.revision <> old.revision + 1 then
      raise exception 'revision conflict: the event is at revision %', old.revision using errcode = 'SL409';
    end if;
    if old.deleted_at is not null and new.deleted_at is not null then
      raise exception 'event_deleted: restore it first' using errcode = 'SL409';
    end if;
    -- v0.2: a restore brings the event back exactly as it was deleted.
    if old.deleted_at is not null and new.deleted_at is null and
       (new.title, new.kind, new.timing, new.start_at, new.end_at, new.start_date, new.end_date, new.zone, new.location,
        new.notes, new.break_minutes, new.shift_code, new.recurrence, new.recurrence_of, new.source, new.leave_covers_work)
       is distinct from
       (old.title, old.kind, old.timing, old.start_at, old.end_at, old.start_date, old.end_date, old.zone, old.location,
        old.notes, old.break_minutes, old.shift_code, old.recurrence, old.recurrence_of, old.source, old.leave_covers_work) then
      raise exception 'a restore cannot change the event; restore, then update' using errcode = 'SL422';
    end if;
    new.updated_by := v_uid;
    new.updated_at := now();
    if old.deleted_at is null and new.deleted_at is not null then
      new.deleted_at := now(); -- server time, never the client's
    end if;
  end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = new.zone) then
    raise exception 'unknown IANA time zone' using errcode = 'SL422';
  end if;
  if new.recurrence_of is not null and not exists (
    select 1 from public.events s
    where s.id = (new.recurrence_of ->> 'seriesId')::uuid and s.calendar_id = new.calendar_id and s.id <> new.id
  ) then
    raise exception 'recurrenceOf must reference a series in the same calendar' using errcode = 'SL422';
  end if;
  update public.households set change_seq = change_seq + 1 where id = new.household_id
  returning change_seq into new.change_seq;
  return new;
end;
$$;

-- Tombstones after a cursor below purged_seq may be gone: only a pull from 0 is safe.
create function public.sl_check_cursor(p_household uuid, p_since bigint) returns void
language plpgsql stable security invoker set search_path = ''
as $$
begin
  if coalesce(p_since, 0) > 0 and p_since < (select h.purged_seq from public.households h where h.id = p_household) then
    raise exception 'cursor_expired: changes this old are no longer kept; pull from the beginning'
      using errcode = 'SL422', hint = 'cursor';
  end if;
end;
$$;

create or replace function public.sync_pull(p_since bigint default 0) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_household uuid := public.current_household();
  v_seq bigint;
begin
  if v_household is null then
    raise exception 'not a member of a paired household' using errcode = '42501';
  end if;
  perform public.sl_check_cursor(v_household, p_since);
  select change_seq into v_seq from public.households where id = v_household;
  return jsonb_build_object(
    'cursor', v_household::text || ':' || v_seq::text,
    'events', coalesce((select jsonb_agg(public.sl_event_json(e) order by e.change_seq)
                        from public.events e where e.household_id = v_household and e.change_seq > p_since), '[]'::jsonb),
    'calendars', coalesce((select jsonb_agg(public.sl_calendar_json(c) order by c.change_seq)
                           from public.calendars c where c.household_id = v_household and c.change_seq > p_since), '[]'::jsonb)
  );
end;
$$;

create or replace function public.sync_pull_page(p_since bigint default 0, p_limit integer default 500) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_household uuid := public.current_household();
  v_seq bigint;
  v_limit integer := least(greatest(coalesce(p_limit, 500), 1), 1000);
  v_rows jsonb;
  v_count integer;
  v_last bigint;
begin
  if v_household is null then
    raise exception 'not a member of a paired household' using errcode = '42501';
  end if;
  perform public.sl_check_cursor(v_household, p_since);
  select change_seq into v_seq from public.households where id = v_household;
  with feed as (
    select e.change_seq as seq, 'event' as kind, public.sl_event_json(e) as body from public.events e
    where e.household_id = v_household and e.change_seq > p_since
    union all
    select c.change_seq, 'calendar', public.sl_calendar_json(c) from public.calendars c
    where c.household_id = v_household and c.change_seq > p_since
    order by 1
    limit v_limit + 1
  )
  select coalesce(jsonb_agg(jsonb_build_object('seq', seq, 'kind', kind, 'body', body) order by seq), '[]'::jsonb), count(*)
  into v_rows, v_count from feed;
  if v_count > v_limit then
    v_rows := v_rows - v_limit; -- drop the extra row (index v_limit, 0-based)
    v_last := (v_rows -> (v_limit - 1) ->> 'seq')::bigint;
  else
    v_last := v_seq;
  end if;
  return jsonb_build_object(
    'cursor', v_household::text || ':' || v_last::text,
    'events', coalesce((select jsonb_agg(r.value -> 'body' order by r.ord) from jsonb_array_elements(v_rows) with ordinality r(value, ord)
                        where r.value ->> 'kind' = 'event'), '[]'::jsonb),
    'calendars', coalesce((select jsonb_agg(r.value -> 'body' order by r.ord) from jsonb_array_elements(v_rows) with ordinality r(value, ord)
                           where r.value ->> 'kind' = 'calendar'), '[]'::jsonb)
  ) || case when v_count > v_limit then '{"hasMore": true}'::jsonb else '{}'::jsonb end;
end;
$$;

-- What Session.retention reports: { "deletedEventDays": N }.
create function public.sync_retention() returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  return jsonb_build_object('deletedEventDays', public.sl_retention_days());
end;
$$;

-- Operator only. Purges tombstones older than the retention period, leaving an
-- ID-only marker, and raises households.purged_seq so older cursors re-pull. A
-- tombstone that a remaining event still names as its series (recurrenceOf) is kept
-- until that event goes too, so the remaining event stays editable.
create function public.sl_purge_tombstones() returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_cutoff timestamptz := now() - make_interval(days => public.sl_retention_days());
  v_count integer;
begin
  with doomed as (
    select e.id from public.events e
    where e.deleted_at is not null and e.deleted_at < v_cutoff
      and not exists (
        select 1 from public.events o
        where o.id <> e.id and o.recurrence_of ->> 'seriesId' = e.id::text
          and not (o.deleted_at is not null and o.deleted_at < v_cutoff))
  ), gone as (
    delete from public.events e using doomed d where e.id = d.id
    returning e.id, e.household_id, e.change_seq
  ), marked as (
    insert into public.purged_events (id, household_id)
    select g.id, g.household_id from gone g
    on conflict (id) do nothing
    returning 1
  ), raised as (
    update public.households h set purged_seq = greatest(h.purged_seq, g.seq)
    from (select household_id, max(change_seq) as seq from gone group by household_id) g
    where h.id = g.household_id
    returning 1
  )
  select count(*) into v_count from gone;
  return v_count;
end;
$$;

-- 4 ------------------------------------------------------------------------------
create table public.session_families (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  idle_expires_at timestamptz not null,
  absolute_expires_at timestamptz not null,
  persistent boolean not null,
  -- RFC 7638 thumbprint (base64url SHA-256) of the device's public key.
  device_key_thumbprint text not null check (device_key_thumbprint ~ '^[A-Za-z0-9_-]{43}$'),
  revoked_at timestamptz,
  revoked_reason text check (revoked_reason in ('signed_out', 'membership_revoked', 'refresh_reuse', 'device_key_mismatch')),
  constraint session_families_revocation check ((revoked_at is null) = (revoked_reason is null))
);
create index session_families_user on public.session_families (user_id);

-- Only SHA-256 (hex) of each single-use refresh token is stored.
create table public.refresh_tokens (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  family_id uuid not null references public.session_families (id) on delete cascade,
  generation integer not null check (generation >= 1),
  created_at timestamptz not null default now(),
  used_at timestamptz
);
create index refresh_tokens_family on public.refresh_tokens (family_id);

alter table public.session_families enable row level security;
alter table public.refresh_tokens enable row level security;
revoke all on public.session_families, public.refresh_tokens from public, anon, authenticated;

create function public.sl_revoke_session_families(p_user uuid, p_reason text) returns integer
language sql security definer set search_path = ''
as $$
  with r as (
    update public.session_families set revoked_at = now(), revoked_reason = p_reason
    where user_id = p_user and revoked_at is null
    returning 1
  )
  select count(*)::integer from r
$$;

-- As in 0001, plus: the leaver's session families are revoked.
create or replace function public.leave_household() returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_household uuid := public.my_household();
begin
  if v_household is null then
    raise exception 'not a member of a household' using errcode = '42501';
  end if;
  update public.household_members set revoked_at = now() where household_id = v_household and user_id = auth.uid();
  update public.invites set revoked_at = coalesce(revoked_at, now()) where household_id = v_household and used_at is null;
  perform public.sl_revoke_session_families(auth.uid(), 'membership_revoked');
end;
$$;

-- As in 0001, plus: the removed partner's session families are revoked.
create or replace function public.remove_partner() returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_household uuid := public.current_household();
  v_partner uuid;
begin
  if v_household is null then
    raise exception 'not a member of a paired household' using errcode = '42501';
  end if;
  update public.household_members set revoked_at = now()
  where household_id = v_household and user_id <> auth.uid() and revoked_at is null
  returning user_id into v_partner;
  if v_partner is null then
    raise exception 'there is no partner to remove' using errcode = 'SL404';
  end if;
  perform public.sl_revoke_session_families(v_partner, 'membership_revoked');
end;
$$;

-- Operator only (cron or the server's housekeeping): the same housekeeping as the
-- SQLite server's maintenance(). Families expired or revoked over a day ago go
-- (their refresh tokens cascade); old tombstones are purged.
create function public.sl_maintenance() returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_day_ago timestamptz := now() - interval '1 day';
  v_families integer;
begin
  with f as (
    delete from public.session_families
    where absolute_expires_at < v_day_ago or idle_expires_at < v_day_ago or (revoked_at is not null and revoked_at < v_day_ago)
    returning 1
  )
  select count(*) into v_families from f;
  return jsonb_build_object('families', v_families, 'tombstones', public.sl_purge_tombstones());
end;
$$;

-- Privileges ----------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
-- Operator-only functions: not callable by any client role.
revoke execute on function public.sl_purge_tombstones(), public.sl_maintenance(), public.sl_revoke_session_families(uuid, text)
  from public, anon, authenticated;
