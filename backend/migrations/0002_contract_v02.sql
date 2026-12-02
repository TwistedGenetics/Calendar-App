-- 0002: contract v0.2 for the PostgreSQL/RLS backend (draft, not provisioned).
-- Non-destructive: no row is changed or removed. One CHECK constraint is
-- widened ('rest'); functions are replaced or added; one column grant and one
-- policy are added. Same rules as the shared core in packages/sync.
--  1. Event kind 'rest' (rota rest-day markers, ui-004).
--  2. Restore is explicit: updating a tombstone is a conflict; a restore may not
--     change content (restore, then update).
--  3. sync_restore_event and the batch 'restore' operation.
--  4. Calendar rename (name only): owner for work calendars, either partner for
--     Family, with revision checks (also on direct table writes).
--  5. Paged change feed (sync_pull_page) with hasMore.
-- `null` clearing optional fields was already supported by sl_update_event.

-- 1 ------------------------------------------------------------------------------
alter table public.events drop constraint events_kind_check;
alter table public.events add constraint events_kind_check check (
  kind in ('shift', 'rest', 'work', 'meeting', 'appointment', 'social', 'household', 'holiday', 'birthday', 'leave', 'reminder', 'other')
);

-- 2 ------------------------------------------------------------------------------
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
        new.notes, new.break_minutes, new.shift_code, new.recurrence, new.recurrence_of, new.source)
       is distinct from
       (old.title, old.kind, old.timing, old.start_at, old.end_at, old.start_date, old.end_date, old.zone, old.location,
        old.notes, old.break_minutes, old.shift_code, old.recurrence, old.recurrence_of, old.source) then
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
    revision = v_cur.revision + 1
  where id = p_id
  returning * into v_row;
  return v_row;
end;
$$;

-- 3 ------------------------------------------------------------------------------
create function public.sl_restore_event(p_id uuid, p_expected integer) returns public.events
language plpgsql security invoker set search_path = ''
as $$
declare
  v_cur public.events;
  v_row public.events;
begin
  v_cur := public.sl_writable_event(p_id, null);
  if v_cur.deleted_at is null then
    raise exception 'not_deleted: the event is not deleted' using errcode = 'SL409', detail = public.sl_event_json(v_cur)::text;
  end if;
  if v_cur.revision <> p_expected then
    raise exception 'revision conflict' using errcode = 'SL409', detail = public.sl_event_json(v_cur)::text;
  end if;
  update public.events set deleted_at = null, revision = v_cur.revision + 1
  where id = p_id
  returning * into v_row;
  return v_row;
end;
$$;

create function public.sync_restore_event(p_operation_id uuid, p_id uuid, p_expected_revision integer) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_request jsonb := jsonb_build_object('method', 'restoreEvent', 'id', p_id, 'expectedRevision', p_expected_revision);
  v_prior jsonb := public.sl_replay(p_operation_id, v_request);
begin
  if v_prior is not null then
    return v_prior;
  end if;
  return public.sl_record(p_operation_id, v_request, public.sl_event_json(public.sl_restore_event(p_id, p_expected_revision)));
end;
$$;

-- Atomic: any failing operation aborts the whole call (all earlier operations roll back).
create or replace function public.sync_apply_batch(p_operation_id uuid, p_batch jsonb) returns jsonb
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
        when 'restore' then
          perform public.sl_check_keys(v_op, array['op', 'id', 'expectedRevision'], 'Batch operation');
          v_row := public.sl_restore_event((v_op ->> 'id')::uuid, (v_op ->> 'expectedRevision')::integer);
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

-- 4 ------------------------------------------------------------------------------
-- Direct calendar updates must advance the revision by exactly one (no silent last-write-wins).
create or replace function public.sl_calendars_before_write() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.id <> old.id or new.household_id <> old.household_id or new.kind <> old.kind
       or new.owner_id is distinct from old.owner_id or new.created_at <> old.created_at then
      raise exception 'calendar identity, kind and owner are immutable' using errcode = 'SL422';
    end if;
    if new.revision <> old.revision + 1 then
      raise exception 'revision conflict: the calendar is at revision %', old.revision using errcode = 'SL409';
    end if;
    new.updated_at := now();
  end if;
  update public.households set change_seq = change_seq + 1 where id = new.household_id
  returning change_seq into new.change_seq;
  return new;
end;
$$;

create policy calendars_update on public.calendars for update to authenticated
  using (public.is_active_member(household_id) and (kind = 'family' or owner_id = auth.uid()))
  with check (public.is_active_member(household_id) and (kind = 'family' or owner_id = auth.uid()));

grant update (name, revision) on public.calendars to authenticated;

create function public.sync_update_calendar(p_operation_id uuid, p_id uuid, p_patch jsonb, p_expected_revision integer) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_request jsonb := jsonb_build_object('method', 'updateCalendar', 'id', p_id, 'patch', p_patch, 'expectedRevision', p_expected_revision);
  v_prior jsonb := public.sl_replay(p_operation_id, v_request);
  v_cur public.calendars;
  v_row public.calendars;
begin
  if v_prior is not null then
    return v_prior;
  end if;
  perform public.sl_check_keys(p_patch, array['name'], 'Calendar patch');
  if jsonb_typeof(p_patch -> 'name') <> 'string' or char_length(btrim(p_patch ->> 'name')) not between 1 and 40 then
    raise exception 'calendar name must be 1-40 characters' using errcode = 'SL422';
  end if;
  select * into v_cur from public.calendars where id = p_id;
  if not found then
    raise exception 'calendar not found' using errcode = 'SL404';
  end if;
  if not (v_cur.kind = 'family' or v_cur.owner_id = auth.uid()) then
    raise exception 'permission denied for this calendar' using errcode = '42501';
  end if;
  if v_cur.revision <> p_expected_revision then
    raise exception 'revision conflict' using errcode = 'SL409', detail = public.sl_calendar_json(v_cur)::text;
  end if;
  update public.calendars set name = btrim(p_patch ->> 'name'), revision = v_cur.revision + 1
  where id = p_id
  returning * into v_row;
  return public.sl_record(p_operation_id, v_request, public.sl_calendar_json(v_row));
end;
$$;

-- 5 ------------------------------------------------------------------------------
-- Paged change feed: at most p_limit rows (events and calendars together) after p_since.
create function public.sync_pull_page(p_since bigint default 0, p_limit integer default 500) returns jsonb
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

revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
