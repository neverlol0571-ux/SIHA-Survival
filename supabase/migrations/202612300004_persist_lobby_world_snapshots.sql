create table if not exists public.game_world_snapshots (
  lobby_id uuid primary key references public.game_lobbies(id) on delete cascade,
  world_data jsonb not null check (jsonb_typeof(world_data) = 'object'),
  revision bigint not null check (revision >= 0),
  updated_at timestamptz not null default now()
);

alter table public.game_world_snapshots enable row level security;
revoke all on table public.game_world_snapshots from public, anon, authenticated;
grant all on table public.game_world_snapshots to service_role;

create or replace function public.siha_load_world_snapshot(p_lobby_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  result jsonb;
begin
  if (select auth.jwt() ->> 'role') is distinct from 'service_role' then
    raise exception 'Server authorization required';
  end if;

  select pg_catalog.jsonb_build_object(
    'world_data', world_data,
    'revision', revision,
    'updated_at', updated_at
  )
  into result
  from public.game_world_snapshots
  where lobby_id = p_lobby_id;

  return result;
end;
$function$;

create or replace function public.siha_save_world_snapshot(
  p_lobby_id uuid,
  p_world_data jsonb,
  p_revision bigint
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  affected integer;
begin
  if (select auth.jwt() ->> 'role') is distinct from 'service_role' then
    raise exception 'Server authorization required';
  end if;

  if p_lobby_id is null or p_revision is null or p_revision < 0
     or p_world_data is null or pg_catalog.jsonb_typeof(p_world_data) <> 'object' then
    raise exception 'Invalid world snapshot';
  end if;

  insert into public.game_world_snapshots (lobby_id, world_data, revision, updated_at)
  values (p_lobby_id, p_world_data, p_revision, pg_catalog.now())
  on conflict (lobby_id) do update
    set world_data = excluded.world_data,
        revision = excluded.revision,
        updated_at = excluded.updated_at
    where public.game_world_snapshots.revision < excluded.revision;

  get diagnostics affected = row_count;
  return affected = 1;
end;
$function$;

revoke all on function public.siha_load_world_snapshot(uuid) from public, anon, authenticated;
revoke all on function public.siha_save_world_snapshot(uuid, jsonb, bigint) from public, anon, authenticated;
grant execute on function public.siha_load_world_snapshot(uuid) to service_role;
grant execute on function public.siha_save_world_snapshot(uuid, jsonb, bigint) to service_role;
