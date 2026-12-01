-- SYNC LIFE schema v1 (migration 0001). DRAFT: hosting is provisional (Supabase
-- proposed, not approved); nothing has been provisioned. Synthetic data only.
--
-- Requires (provided by Supabase; emulated locally by backend/local/supabase-emulation.sql):
--   roles `anon`, `authenticated`; schema `auth` with `auth.users(id)` and `auth.uid()`.
--
-- Security model (mirrors packages/sync createMemoryBackend and AUTHZ_MATRIX):
--   * identity is auth.uid() only; no table accepts a role or author from clients
--   * a user reads only their active (non-revoked) membership's paired household
--   * work calendars are writable by their owner only; the family calendar by both
--   * outsiders and revoked members see nothing; no hard deletes (tombstones only)
--   * server-managed columns are set by triggers and are not writable (column grants)
--   * every event update must move the revision forward by exactly one (no silent
--     last-write-wins), enforced in a trigger so it also holds for direct table writes
--   * a per-household change sequence orders the change feed (clocks never do)
-- Custom SQLSTATEs: SL409 conflict, SL422 invalid input, SL404 not found, SL401 invite/pairing refusal.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 60),
  status text not null default 'pending' check (status in ('pending', 'active')),
  change_seq bigint not null default 0,
  created_at timestamptz not null default now()
);

create table public.household_members (
  household_id uuid not null references public.households (id),
  user_id uuid not null references auth.users (id),
  display_name text not null check (char_length(btrim(display_name)) between 1 and 100),
  initials text not null check (char_length(btrim(initials)) between 1 and 4),
  joined_at timestamptz not null default now(),
  revoked_at timestamptz,
  primary key (household_id, user_id)
);

-- A user has at most one active membership.
create unique index household_members_one_active on public.household_members (user_id) where revoked_at is null;

create table public.calendars (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id),
  kind text not null check (kind in ('work', 'family')),
  owner_id uuid,
  name text not null check (char_length(btrim(name)) between 1 and 40),
  color text not null check (color ~ '^#[0-9A-Fa-f]{6}$'),
  revision integer not null default 1 check (revision >= 1),
  change_seq bigint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Work calendars need an owner; the family calendar has none.
  constraint calendars_owner_matches_kind check ((kind = 'work') = (owner_id is not null)),
  -- The owner must be a member of the same household.
  constraint calendars_owner_is_member foreign key (household_id, owner_id) references public.household_members (household_id, user_id),
  constraint calendars_id_household unique (id, household_id)
);

create unique index calendars_one_work_per_owner on public.calendars (household_id, owner_id) where kind = 'work';
create unique index calendars_one_family on public.calendars (household_id) where kind = 'family';

create table public.events (
  id uuid primary key,
  household_id uuid not null,
  calendar_id uuid not null,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  kind text not null check (kind in ('shift', 'work', 'meeting', 'appointment', 'social', 'household', 'holiday', 'birthday', 'leave', 'reminder', 'other')),
  timing text not null check (timing in ('timed', 'all-day')),
  start_at timestamptz,
  end_at timestamptz,
  start_date date,
  end_date date,
  zone text not null,
  location text check (char_length(location) <= 300),
  notes text check (char_length(notes) <= 5000),
  break_minutes integer check (break_minutes between 0 and 1440),
  shift_code text check (char_length(shift_code) between 1 and 12),
  recurrence jsonb check (recurrence is null or jsonb_typeof(recurrence) = 'object'),
  recurrence_of jsonb check (recurrence_of is null or jsonb_typeof(recurrence_of) = 'object'),
  source jsonb check (source is null or jsonb_typeof(source) = 'object'),
  revision integer not null default 1 check (revision >= 1),
  created_by uuid not null default auth.uid() references auth.users (id),
  updated_by uuid not null default auth.uid() references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  change_seq bigint not null default 0,
  -- household_id always matches the calendar's household.
  constraint events_calendar_household foreign key (calendar_id, household_id) references public.calendars (id, household_id),
  -- Timed: instants, end after start. All-day: local dates, exclusive end after start.
  constraint events_timing_shape check (
    (timing = 'timed' and start_at is not null and end_at is not null and start_date is null and end_date is null and end_at > start_at)
    or (timing = 'all-day' and start_date is not null and end_date is not null and start_at is null and end_at is null and end_date > start_date)
  )
);

create index events_feed on public.events (household_id, change_seq);
create index events_calendar on public.events (calendar_id);

create table public.invites (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id),
  created_by uuid not null references auth.users (id),
  -- Only a SHA-256 hash of the single-use code is stored.
  code_hash bytea not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  used_by uuid references auth.users (id),
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check (expires_at > created_at)
);

-- Idempotency log: one row per (user, operation ID); only successful writes are recorded.
create table public.operation_log (
  user_id uuid not null default auth.uid(),
  operation_id uuid not null,
  fingerprint text not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, operation_id)
);

-- ---------------------------------------------------------------------------
-- Identity helpers (SECURITY DEFINER so policies do not recurse through RLS)
-- ---------------------------------------------------------------------------

-- Household of the caller's active membership (pending or paired).
create function public.my_household() returns uuid
language sql stable security definer set search_path = ''
as $$
  select m.household_id from public.household_members m
  where m.user_id = auth.uid() and m.revoked_at is null
$$;

-- Household of the caller's active membership, only once paired.
create function public.current_household() returns uuid
language sql stable security definer set search_path = ''
as $$
  select m.household_id
  from public.household_members m
  join public.households h on h.id = m.household_id
  where m.user_id = auth.uid() and m.revoked_at is null and h.status = 'active'
$$;

create function public.is_active_member(p_household uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_household is not null and p_household = public.current_household()
$$;

create function public.can_write_calendar(p_calendar uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.calendars c
    where c.id = p_calendar
      and c.household_id = public.current_household()
      and (c.kind = 'family' or c.owner_id = auth.uid())
  )
$$;

-- ---------------------------------------------------------------------------
-- Invariants (triggers)
-- ---------------------------------------------------------------------------

-- At most two member rows per household, ever (a revoked row still counts: no third member).
create function public.sl_members_before_insert() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from public.households where id = new.household_id for update;
  if (select count(*) from public.household_members where household_id = new.household_id) >= 2 then
    raise exception 'household_full' using errcode = 'SL401';
  end if;
  return new;
end;
$$;

create trigger household_members_max_two before insert on public.household_members
for each row execute function public.sl_members_before_insert();

-- A paired (active) household has exactly two members, two work calendars with
-- distinct owners and one family calendar. Checked at commit (deferred).
create function public.sl_check_household_shape() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_household uuid;
  v_status text;
begin
  if tg_table_name = 'households' then
    v_household := new.id;
  elsif tg_op = 'DELETE' then
    v_household := old.household_id;
  else
    v_household := new.household_id;
  end if;
  select status into v_status from public.households where id = v_household;
  if v_status = 'active' and (
    (select count(*) from public.household_members where household_id = v_household) <> 2
    or (select count(*) from public.calendars where household_id = v_household and kind = 'work') <> 2
    or (select count(distinct owner_id) from public.calendars where household_id = v_household and kind = 'work') <> 2
    or (select count(*) from public.calendars where household_id = v_household and kind = 'family') <> 1
  ) then
    raise exception 'household % must have two members, two owner work calendars and one family calendar', v_household
      using errcode = '23514';
  end if;
  return null;
end;
$$;

create constraint trigger households_shape after insert or update on public.households
deferrable initially deferred for each row execute function public.sl_check_household_shape();

create constraint trigger calendars_shape after insert or update or delete on public.calendars
deferrable initially deferred for each row execute function public.sl_check_household_shape();

-- Calendars: bump the household change sequence and keep server-managed columns.
create function public.sl_calendars_before_write() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.id <> old.id or new.household_id <> old.household_id or new.kind <> old.kind
       or new.owner_id is distinct from old.owner_id or new.created_at <> old.created_at then
      raise exception 'calendar identity, kind and owner are immutable' using errcode = 'SL422';
    end if;
    new.revision := old.revision + 1;
    new.updated_at := now();
  end if;
  update public.households set change_seq = change_seq + 1 where id = new.household_id
  returning change_seq into new.change_seq;
  return new;
end;
$$;

create trigger calendars_before_write before insert or update on public.calendars
for each row execute function public.sl_calendars_before_write();

-- Events: server-managed fields, revision rule, tombstones, zone and series checks,
-- change sequence. Runs for RPCs and for direct table writes alike.
create function public.sl_events_before_write() returns trigger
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
      raise exception 'the event is deleted; restore it by clearing deleted_at' using errcode = 'SL409';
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

create trigger events_before_write before insert or update on public.events
for each row execute function public.sl_events_before_write();

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.households enable row level security;
alter table public.household_members enable row level security;
alter table public.calendars enable row level security;
alter table public.events enable row level security;
alter table public.invites enable row level security;
alter table public.operation_log enable row level security;

create policy households_select on public.households for select to authenticated
  using (id = public.my_household());

create policy members_select on public.household_members for select to authenticated
  using (household_id = public.my_household());

create policy calendars_select on public.calendars for select to authenticated
  using (public.is_active_member(household_id));

create policy events_select on public.events for select to authenticated
  using (public.is_active_member(household_id));

create policy events_insert on public.events for insert to authenticated
  with check (public.can_write_calendar(calendar_id));

create policy events_update on public.events for update to authenticated
  using (public.can_write_calendar(calendar_id))
  with check (public.can_write_calendar(calendar_id));

-- No delete policy on any table: deletes are tombstones (UPDATE deleted_at).
-- invites: no policies at all; only the SECURITY DEFINER pairing functions touch it.

create policy operation_log_select on public.operation_log for select to authenticated
  using (user_id = auth.uid());

create policy operation_log_insert on public.operation_log for insert to authenticated
  with check (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- Privileges: least privilege, column-level for writes
-- ---------------------------------------------------------------------------

revoke all on all tables in schema public from public, anon, authenticated;
grant usage on schema public to authenticated;
grant select on public.households, public.household_members, public.calendars, public.events to authenticated;
grant insert (id, calendar_id, title, kind, timing, start_at, end_at, start_date, end_date, zone, location, notes,
              break_minutes, shift_code, recurrence, recurrence_of, source)
  on public.events to authenticated;
grant update (title, kind, timing, start_at, end_at, start_date, end_date, zone, location, notes,
              break_minutes, shift_code, recurrence, recurrence_of, source, revision, deleted_at)
  on public.events to authenticated;
grant select, insert (operation_id, fingerprint, result) on public.operation_log to authenticated;

-- ---------------------------------------------------------------------------
-- JSON helpers (contract shapes)
-- ---------------------------------------------------------------------------

create function public.sl_iso(p_ts timestamptz) returns text
language sql immutable set search_path = ''
as $$
  select to_char(p_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;

create function public.sl_event_json(e public.events) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', e.id, 'householdId', e.household_id, 'calendarId', e.calendar_id,
    'title', e.title, 'kind', e.kind, 'timing', e.timing,
    'start', public.sl_iso(e.start_at), 'end', public.sl_iso(e.end_at),
    'startDate', to_char(e.start_date, 'YYYY-MM-DD'), 'endDate', to_char(e.end_date, 'YYYY-MM-DD'),
    'zone', e.zone, 'location', e.location, 'notes', e.notes, 'breakMinutes', e.break_minutes,
    'shiftCode', e.shift_code, 'recurrence', e.recurrence, 'recurrenceOf', e.recurrence_of, 'source', e.source,
    'revision', e.revision, 'createdBy', e.created_by, 'updatedBy', e.updated_by,
    'createdAt', public.sl_iso(e.created_at), 'updatedAt', public.sl_iso(e.updated_at),
    'deletedAt', public.sl_iso(e.deleted_at)
  ))
$$;

create function public.sl_calendar_json(c public.calendars) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', c.id, 'householdId', c.household_id, 'kind', c.kind, 'ownerId', c.owner_id, 'name', c.name,
    'color', c.color, 'revision', c.revision, 'createdAt', public.sl_iso(c.created_at), 'updatedAt', public.sl_iso(c.updated_at)
  )
$$;

create function public.sl_check_keys(p_obj jsonb, p_allowed text[], p_what text) returns void
language plpgsql immutable set search_path = ''
as $$
declare
  v_bad text;
begin
  if p_obj is null or jsonb_typeof(p_obj) <> 'object' then
    raise exception '% must be an object', p_what using errcode = 'SL422';
  end if;
  select string_agg(k, ', ' order by k) into v_bad from jsonb_object_keys(p_obj) k where not (k = any (p_allowed));
  if v_bad is not null then
    raise exception '% contains fields that cannot be set by a client: %', p_what, v_bad using errcode = 'SL422';
  end if;
end;
$$;

-- JSON types must match the contract (no silent coercion of, say, a numeric title).
create function public.sl_check_types(p_obj jsonb, p_allow_null boolean) returns void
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
       or (r.key in ('recurrence', 'recurrenceOf', 'source') and r.t <> 'object') then
      raise exception 'field % has the wrong type', r.key using errcode = 'SL422';
    end if;
  end loop;
end;
$$;

create function public.sl_instant(p_value text) returns timestamptz
language plpgsql stable set search_path = ''
as $$
begin
  if p_value is null then
    return null;
  end if;
  if p_value !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$' then
    raise exception 'instants must be ISO 8601 UTC ending in Z' using errcode = 'SL422';
  end if;
  return p_value::timestamptz;
end;
$$;

create function public.sl_date(p_value text) returns date
language plpgsql immutable set search_path = ''
as $$
begin
  if p_value is null then
    return null;
  end if;
  if p_value !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'dates must be YYYY-MM-DD' using errcode = 'SL422';
  end if;
  return p_value::date;
end;
$$;

-- ---------------------------------------------------------------------------
-- Write RPCs (SECURITY INVOKER: RLS, column grants and triggers all apply)
-- ---------------------------------------------------------------------------

create function public.sl_insert_event(p_draft jsonb) returns public.events
language plpgsql security invoker set search_path = ''
as $$
declare
  v_row public.events;
  v_id uuid;
begin
  perform public.sl_check_keys(p_draft,
    array['id', 'calendarId', 'title', 'kind', 'location', 'notes', 'breakMinutes', 'shiftCode', 'recurrence',
          'recurrenceOf', 'source', 'zone', 'timing', 'start', 'end', 'startDate', 'endDate'], 'Event draft');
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
  insert into public.events (id, calendar_id, title, kind, timing, start_at, end_at, start_date, end_date, zone,
                             location, notes, break_minutes, shift_code, recurrence, recurrence_of, source)
  values (v_id, (p_draft ->> 'calendarId')::uuid, p_draft ->> 'title', p_draft ->> 'kind', p_draft ->> 'timing',
          public.sl_instant(p_draft ->> 'start'), public.sl_instant(p_draft ->> 'end'),
          public.sl_date(p_draft ->> 'startDate'), public.sl_date(p_draft ->> 'endDate'), p_draft ->> 'zone',
          p_draft ->> 'location', p_draft ->> 'notes', (p_draft ->> 'breakMinutes')::integer, p_draft ->> 'shiftCode',
          p_draft -> 'recurrence', p_draft -> 'recurrenceOf', p_draft -> 'source')
  returning * into v_row;
  return v_row;
end;
$$;

-- Loads an event the caller may change; raises not-found / forbidden / conflict.
create function public.sl_writable_event(p_id uuid, p_expected integer) returns public.events
language plpgsql security invoker set search_path = ''
as $$
declare
  v_row public.events;
begin
  select * into v_row from public.events where id = p_id;
  if not found then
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

create function public.sl_update_event(p_id uuid, p_patch jsonb, p_expected integer) returns public.events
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
          'zone', 'timing', 'start', 'end', 'startDate', 'endDate'], 'Patch');
  if p_patch = '{}'::jsonb then
    raise exception 'patch has no changes' using errcode = 'SL422';
  end if;
  perform public.sl_check_types(p_patch, true);
  select string_agg(key, ', ') into v_bad from jsonb_each(p_patch)
  where jsonb_typeof(value) = 'null'
    and key not in ('location', 'notes', 'breakMinutes', 'shiftCode', 'recurrence', 'recurrenceOf', 'source');
  if v_bad is not null then
    raise exception 'required fields cannot be cleared: %', v_bad using errcode = 'SL422';
  end if;
  v_cur := public.sl_writable_event(p_id, null);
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
    revision = v_cur.revision + 1,
    deleted_at = null -- an update at the tombstone's revision restores it
  where id = p_id
  returning * into v_row;
  return v_row;
end;
$$;

create function public.sl_delete_event(p_id uuid, p_expected integer) returns public.events
language plpgsql security invoker set search_path = ''
as $$
declare
  v_cur public.events;
  v_row public.events;
begin
  v_cur := public.sl_writable_event(p_id, p_expected);
  if v_cur.deleted_at is not null then
    return v_cur; -- deleting is idempotent
  end if;
  update public.events set deleted_at = now(), revision = v_cur.revision + 1
  where id = p_id
  returning * into v_row;
  return v_row;
end;
$$;

-- Idempotency: returns the stored result for a replay, raises for a reused ID.
create function public.sl_replay(p_operation_id uuid, p_request jsonb) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_log public.operation_log;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if public.current_household() is null then
    raise exception 'not a member of a paired household' using errcode = '42501';
  end if;
  select * into v_log from public.operation_log where user_id = auth.uid() and operation_id = p_operation_id;
  if not found then
    return null;
  end if;
  if v_log.fingerprint <> encode(sha256(convert_to(p_request::text, 'UTF8')), 'hex') then
    raise exception 'operation ID already used for a different request' using errcode = 'SL422';
  end if;
  return v_log.result;
end;
$$;

create function public.sl_record(p_operation_id uuid, p_request jsonb, p_result jsonb) returns jsonb
language sql security invoker set search_path = ''
as $$
  insert into public.operation_log (operation_id, fingerprint, result)
  values (p_operation_id, encode(sha256(convert_to(p_request::text, 'UTF8')), 'hex'), p_result)
  returning result
$$;

create function public.sync_create_event(p_operation_id uuid, p_draft jsonb) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_request jsonb := jsonb_build_object('method', 'createEvent', 'draft', p_draft);
  v_prior jsonb := public.sl_replay(p_operation_id, v_request);
begin
  if v_prior is not null then
    return v_prior;
  end if;
  return public.sl_record(p_operation_id, v_request, public.sl_event_json(public.sl_insert_event(p_draft)));
end;
$$;

create function public.sync_update_event(p_operation_id uuid, p_id uuid, p_patch jsonb, p_expected_revision integer) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_request jsonb := jsonb_build_object('method', 'updateEvent', 'id', p_id, 'patch', p_patch, 'expectedRevision', p_expected_revision);
  v_prior jsonb := public.sl_replay(p_operation_id, v_request);
begin
  if v_prior is not null then
    return v_prior;
  end if;
  return public.sl_record(p_operation_id, v_request, public.sl_event_json(public.sl_update_event(p_id, p_patch, p_expected_revision)));
end;
$$;

create function public.sync_delete_event(p_operation_id uuid, p_id uuid, p_expected_revision integer) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_request jsonb := jsonb_build_object('method', 'deleteEvent', 'id', p_id, 'expectedRevision', p_expected_revision);
  v_prior jsonb := public.sl_replay(p_operation_id, v_request);
begin
  if v_prior is not null then
    return v_prior;
  end if;
  return public.sl_record(p_operation_id, v_request, public.sl_event_json(public.sl_delete_event(p_id, p_expected_revision)));
end;
$$;

-- Atomic: any failing operation aborts the whole call (all earlier operations roll back).
create function public.sync_apply_batch(p_operation_id uuid, p_batch jsonb) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_request jsonb := jsonb_build_object('method', 'applyBatch', 'batch', p_batch);
  v_prior jsonb := public.sl_replay(p_operation_id, v_request);
  v_ops jsonb;
  v_op jsonb;
  v_events jsonb := '[]'::jsonb;
  v_row public.events;
  v_state text;
  v_message text;
  v_detail text;
begin
  if v_prior is not null then
    return v_prior;
  end if;
  perform public.sl_check_keys(p_batch, array['batchId', 'operations'], 'Batch');
  v_ops := p_batch -> 'operations';
  if jsonb_typeof(v_ops) <> 'array' or jsonb_array_length(v_ops) not between 1 and 500 then
    raise exception 'a batch needs 1-500 operations' using errcode = 'SL422';
  end if;
  for i in 0 .. jsonb_array_length(v_ops) - 1 loop
    v_op := v_ops -> i;
    begin
      case v_op ->> 'op'
        when 'create' then
          perform public.sl_check_keys(v_op, array['op', 'draft'], 'Batch operation');
          v_row := public.sl_insert_event(v_op -> 'draft');
        when 'update' then
          perform public.sl_check_keys(v_op, array['op', 'id', 'patch', 'expectedRevision'], 'Batch operation');
          v_row := public.sl_update_event((v_op ->> 'id')::uuid, v_op -> 'patch', (v_op ->> 'expectedRevision')::integer);
        when 'delete' then
          perform public.sl_check_keys(v_op, array['op', 'id', 'expectedRevision'], 'Batch operation');
          v_row := public.sl_delete_event((v_op ->> 'id')::uuid, (v_op ->> 'expectedRevision')::integer);
        else
          raise exception 'unknown batch operation' using errcode = 'SL422';
      end case;
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate, v_message = message_text, v_detail = pg_exception_detail;
      raise exception 'batch operation % failed: %', i + 1, v_message
        using errcode = v_state, detail = coalesce(v_detail, ''), hint = 'operations.' || i;
    end;
    v_events := v_events || jsonb_build_array(public.sl_event_json(v_row));
  end loop;
  return public.sl_record(p_operation_id, v_request, jsonb_build_object('batchId', p_batch ->> 'batchId', 'events', v_events));
end;
$$;

-- Change feed: everything in the caller's household after `p_since`, ordered by
-- the change sequence, tombstones included. The cursor is read before the rows,
-- so a concurrent commit can only cause a harmless re-delivery, never a gap.
create function public.sync_pull(p_since bigint default 0) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_household uuid := public.current_household();
  v_seq bigint;
begin
  if v_household is null then
    raise exception 'not a member of a paired household' using errcode = '42501';
  end if;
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

-- ---------------------------------------------------------------------------
-- Pairing RPCs (SECURITY DEFINER: they write tables clients cannot write)
-- ---------------------------------------------------------------------------

create function public.sl_refuse(p_reason text) returns void
language plpgsql immutable set search_path = ''
as $$
begin
  raise exception '%', p_reason using errcode = 'SL401';
end;
$$;

create function public.create_household(p_name text, p_display_name text, p_initials text,
                                        p_work_name text, p_work_color text, p_family_name text, p_family_color text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_household uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if public.my_household() is not null then
    perform public.sl_refuse('already_member');
  end if;
  insert into public.households (name) values (btrim(p_name)) returning id into v_household;
  insert into public.household_members (household_id, user_id, display_name, initials)
  values (v_household, v_uid, btrim(p_display_name), btrim(p_initials));
  insert into public.calendars (household_id, kind, owner_id, name, color)
  values (v_household, 'work', v_uid, btrim(p_work_name), p_work_color),
         (v_household, 'family', null, btrim(p_family_name), p_family_color);
  return v_household;
end;
$$;

create function public.create_invite(p_ttl_minutes integer default 1440) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_household public.households;
  v_code text;
  v_expires timestamptz;
begin
  select h.* into v_household from public.households h where h.id = public.my_household() for update;
  if not found then
    raise exception 'not a member of a household' using errcode = '42501';
  end if;
  if v_household.status <> 'pending' or (select count(*) from public.household_members where household_id = v_household.id) >= 2 then
    perform public.sl_refuse('household_not_pending');
  end if;
  if p_ttl_minutes is null or p_ttl_minutes not between 5 and 10080 then
    raise exception 'ttl must be 5-10080 minutes' using errcode = 'SL422';
  end if;
  -- At most one live invite: a new one supersedes the old.
  update public.invites set revoked_at = now()
  where household_id = v_household.id and used_at is null and revoked_at is null;
  v_code := replace(gen_random_uuid()::text, '-', ''); -- 122 random bits
  v_expires := now() + make_interval(mins => p_ttl_minutes);
  insert into public.invites (household_id, created_by, code_hash, expires_at)
  values (v_household.id, v_uid, sha256(convert_to(v_code, 'UTF8')), v_expires);
  return jsonb_build_object('code', v_code, 'expiresAt', public.sl_iso(v_expires));
end;
$$;

create function public.accept_invite(p_code text, p_display_name text, p_initials text, p_work_name text, p_work_color text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_invite public.invites;
  v_household public.households;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  select * into v_invite from public.invites where code_hash = sha256(convert_to(coalesce(p_code, ''), 'UTF8')) for update;
  if not found then perform public.sl_refuse('invite_not_found'); end if;
  if v_invite.revoked_at is not null then perform public.sl_refuse('invite_revoked'); end if;
  if v_invite.used_at is not null then perform public.sl_refuse('invite_used'); end if;
  if v_invite.expires_at <= now() then perform public.sl_refuse('invite_expired'); end if;
  if v_invite.created_by = v_uid then perform public.sl_refuse('self_invite'); end if;
  if public.my_household() is not null then perform public.sl_refuse('already_member'); end if;
  select * into v_household from public.households where id = v_invite.household_id for update;
  if (select count(*) from public.household_members where household_id = v_household.id) >= 2 then
    perform public.sl_refuse('household_full');
  end if;
  if v_household.status <> 'pending' then perform public.sl_refuse('household_not_pending'); end if;
  insert into public.household_members (household_id, user_id, display_name, initials)
  values (v_household.id, v_uid, btrim(p_display_name), btrim(p_initials));
  insert into public.calendars (household_id, kind, owner_id, name, color)
  values (v_household.id, 'work', v_uid, btrim(p_work_name), p_work_color);
  update public.households set status = 'active' where id = v_household.id;
  update public.invites set used_at = now(), used_by = v_uid where id = v_invite.id;
  return v_household.id;
end;
$$;

create function public.revoke_invite(p_code text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_invite public.invites;
begin
  select * into v_invite from public.invites
  where code_hash = sha256(convert_to(coalesce(p_code, ''), 'UTF8')) and household_id = public.my_household() for update;
  if not found then perform public.sl_refuse('invite_not_found'); end if;
  if v_invite.used_at is not null then perform public.sl_refuse('invite_used'); end if;
  update public.invites set revoked_at = coalesce(revoked_at, now()) where id = v_invite.id;
end;
$$;

-- The caller leaves; access stops at once (RLS uses revoked_at).
create function public.leave_household() returns void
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
end;
$$;

-- The caller removes their partner; the partner's access stops at once.
create function public.remove_partner() returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_household uuid := public.current_household();
begin
  if v_household is null then
    raise exception 'not a member of a paired household' using errcode = '42501';
  end if;
  update public.household_members set revoked_at = now()
  where household_id = v_household and user_id <> auth.uid() and revoked_at is null;
  if not found then
    raise exception 'there is no partner to remove' using errcode = 'SL404';
  end if;
end;
$$;

-- Functions: nothing for anon; authenticated may call the helpers used by policies and invoker RPCs.
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
