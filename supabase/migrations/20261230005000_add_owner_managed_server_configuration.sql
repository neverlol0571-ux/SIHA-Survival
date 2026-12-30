alter table public.game_lobbies
  add column if not exists server_config jsonb not null default '{}'::jsonb;

alter table public.game_lobbies
  drop constraint if exists game_lobbies_server_config_object_check;
alter table public.game_lobbies
  add constraint game_lobbies_server_config_object_check
  check (jsonb_typeof(server_config) = 'object');

create or replace function public.siha_update_lobby_config(p_lobby_id uuid, p_config jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor uuid := auth.uid();
  updated_config jsonb;
  cfg_max integer;
  cfg_resource integer;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_lobby_id is null or p_config is null or jsonb_typeof(p_config) <> 'object' then
    raise exception 'Invalid server configuration' using errcode = '22023';
  end if;
  if p_config->>'schemaVersion' <> '1'
     or jsonb_typeof(p_config->'map') <> 'object'
     or jsonb_typeof(p_config->'economy') <> 'object'
     or jsonb_typeof(p_config->'survival') <> 'object'
     or jsonb_typeof(p_config->'combat') <> 'object'
     or jsonb_typeof(p_config->'building') <> 'object'
     or jsonb_typeof(p_config->'teams') <> 'object'
     or jsonb_typeof(p_config->'progression') <> 'object'
     or jsonb_typeof(p_config->'schedule') <> 'object'
     or jsonb_typeof(p_config->'access') <> 'object'
     or jsonb_typeof(p_config->'mods') <> 'object' then
    raise exception 'Configuration schema is incomplete' using errcode = '22023';
  end if;
  if coalesce(p_config->>'name','') = '' or length(p_config->>'name') > 48
     or length(coalesce(p_config->>'description','')) > 500 then
    raise exception 'Invalid server identity' using errcode = '22023';
  end if;
  if coalesce(p_config->>'maxPlayers','') !~ '^[0-9]+$' then raise exception 'Invalid maxPlayers' using errcode = '22023'; end if;
  cfg_max := (p_config->>'maxPlayers')::integer;
  if cfg_max < 2 or cfg_max > 32 then raise exception 'maxPlayers must be 2..32' using errcode = '22023'; end if;
  if coalesce(p_config#>>'{map,sectorsX}','') !~ '^[0-9]+$'
     or coalesce(p_config#>>'{map,sectorsZ}','') !~ '^[0-9]+$'
     or (p_config#>>'{map,sectorsX}')::integer not between 3 and 12
     or (p_config#>>'{map,sectorsZ}')::integer not between 3 and 12 then
    raise exception 'Map sectors must be 3..12 on each axis' using errcode = '22023';
  end if;
  if coalesce(p_config#>>'{economy,resourceMultiplier}','') !~ '^[0-9]+$' then
    raise exception 'Invalid resource multiplier' using errcode = '22023';
  end if;
  cfg_resource := (p_config#>>'{economy,resourceMultiplier}')::integer;
  if cfg_resource not between 1 and 100 then raise exception 'Resource multiplier must be 1..100' using errcode = '22023'; end if;
  if coalesce(p_config#>>'{combat,pvp}','') not in ('enabled','disabled','safe-zones') then
    raise exception 'Invalid PvP mode' using errcode = '22023';
  end if;

  update public.game_lobbies
    set server_config = p_config,
        name = p_config->>'name',
        max_players = cfg_max::smallint,
        resource_multiplier = cfg_resource,
        updated_at = pg_catalog.now()
    where id = p_lobby_id and created_by = actor
    returning server_config into updated_config;
  if updated_config is null then raise exception 'Only the server owner can change settings' using errcode = '42501'; end if;
  return updated_config;
end;
$function$;

create or replace function public.siha_get_lobby_config(p_lobby_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  result jsonb;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select l.server_config into result
    from public.game_lobbies l
    where l.id = p_lobby_id and l.created_by = auth.uid();
  if result is null then raise exception 'Only the server owner can read settings' using errcode = '42501'; end if;
  return result;
end;
$function$;

revoke all on function public.siha_update_lobby_config(uuid,jsonb) from public, anon;
revoke all on function public.siha_get_lobby_config(uuid) from public, anon;
grant execute on function public.siha_update_lobby_config(uuid,jsonb) to authenticated;
grant execute on function public.siha_get_lobby_config(uuid) to authenticated;