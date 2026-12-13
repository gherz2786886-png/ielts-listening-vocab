-- Review and run ONLY in the intended Supabase project after approval.
-- Adds new study-only objects. Does not migrate or delete any existing data.
begin;

do $$ begin
  if to_regclass('public.study_sync_heads') is not null and
     obj_description(to_regclass('public.study_sync_heads'), 'pg_class') is distinct from 'ielts-study-sync-v1' then
    raise exception 'Existing study_sync_heads is not owned by this feature; use a dedicated project';
  end if;
  if to_regclass('public.study_sync_events') is not null and
     obj_description(to_regclass('public.study_sync_events'), 'pg_class') is distinct from 'ielts-study-sync-v1' then
    raise exception 'Existing study_sync_events is not owned by this feature; use a dedicated project';
  end if;
end $$;

create table if not exists public.study_sync_heads (
  user_id uuid primary key references auth.users(id),
  revision bigint not null default 0 check (revision >= 0)
);
create table if not exists public.study_sync_events (
  user_id uuid not null references auth.users(id),
  event_id uuid not null,
  revision bigint not null check (revision > 0),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  primary key (user_id, event_id),
  unique (user_id, revision)
);
comment on table public.study_sync_heads is 'ielts-study-sync-v1';
comment on table public.study_sync_events is 'ielts-study-sync-v1';
alter table public.study_sync_heads enable row level security;
alter table public.study_sync_events enable row level security;
revoke all on public.study_sync_heads, public.study_sync_events from public, anon, authenticated;
grant select on public.study_sync_heads, public.study_sync_events to authenticated;

-- Named policies are created only once so rerunning setup does not remove data/policies.
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'study_sync_heads' and policyname = 'study_heads_own') then
    create policy study_heads_own on public.study_sync_heads for select to authenticated using ((select auth.uid()) = user_id);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'study_sync_events' and policyname = 'study_events_own') then
    create policy study_events_own on public.study_sync_events for select to authenticated using ((select auth.uid()) = user_id);
  end if;
end $$;

create or replace function public.sync_study_events(p_events jsonb default '[]'::jsonb, p_since bigint default 0)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  current_revision bigint;
  item jsonb;
  item_id uuid;
  previous jsonb;
  page jsonb;
  next_cursor bigint;
begin
  if caller is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_since is null or p_since < 0 or p_events is null or jsonb_typeof(p_events) <> 'array' then
    raise exception 'Invalid sync request' using errcode = '22023';
  end if;
  if jsonb_array_length(p_events) > 100 or octet_length(p_events::text) > 524288 then
    raise exception 'Sync batch too large' using errcode = '22023';
  end if;
  insert into public.study_sync_heads(user_id) values (caller) on conflict do nothing;
  -- Serialize a user's batches. Revision order equals committed transaction order,
  -- so a later cursor cannot skip an earlier uncommitted write.
  select revision into current_revision from public.study_sync_heads where user_id = caller for update;
  if p_since > current_revision then raise exception 'Sync cursor exceeds server history' using errcode = '22023'; end if;
  for item in select value from jsonb_array_elements(p_events) loop
    if jsonb_typeof(item) <> 'object' or coalesce(item->>'kind', '') not in ('seed', 'change') or
       coalesce(item->>'id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' or
       coalesce(item->>'at', '') !~ '^[0-9]{1,16}$' or jsonb_typeof(item->'changes') is distinct from 'array' then
      raise exception 'Invalid study event' using errcode = '22023';
    end if;
    if jsonb_array_length(item->'changes') < 1 or jsonb_array_length(item->'changes') > 200 or octet_length(item::text) > 400000 then
      raise exception 'Study event too large' using errcode = '22023';
    end if;
    item_id := (item->>'id')::uuid;
    select payload into previous from public.study_sync_events where user_id = caller and event_id = item_id;
    if found then
      if previous <> item then raise exception 'Event ID conflict' using errcode = '22023'; end if;
    else
      if current_revision >= 50000 then raise exception 'Study history limit reached; export before maintenance' using errcode = '54000'; end if;
      current_revision := current_revision + 1;
      insert into public.study_sync_events(user_id, event_id, revision, payload) values (caller, item_id, current_revision, item);
    end if;
  end loop;
  update public.study_sync_heads set revision = current_revision where user_id = caller;
  select coalesce(jsonb_agg(jsonb_build_object('event_id', event_id, 'revision', revision, 'payload', payload) order by revision), '[]'::jsonb),
         coalesce(max(revision), p_since)
    into page, next_cursor
    from (select event_id, revision, payload from public.study_sync_events
          where user_id = caller and revision > p_since order by revision limit 1000) as batch;
  return jsonb_build_object('events', page, 'cursor', next_cursor, 'head', current_revision, 'has_more', next_cursor < current_revision);
end;
$$;
revoke all on function public.sync_study_events(jsonb, bigint) from public, anon;
grant execute on function public.sync_study_events(jsonb, bigint) to authenticated;
commit;
