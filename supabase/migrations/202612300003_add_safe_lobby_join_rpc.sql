create or replace function public.siha_join_lobby(p_lobby_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  current_user_id uuid := auth.uid();
  lobby_status text;
  lobby_capacity smallint;
  current_members integer;
begin
  if current_user_id is null then
    raise exception 'Authentication required';
  end if;

  select status, max_players
    into lobby_status, lobby_capacity
    from public.game_lobbies
    where id = p_lobby_id
    for update;

  if not found then
    raise exception 'Lobby not found';
  end if;

  if lobby_status <> 'open' then
    raise exception 'Lobby is not open';
  end if;

  if exists (
    select 1 from public.lobby_members
    where lobby_id = p_lobby_id and user_id = current_user_id
  ) then
    return;
  end if;

  select count(*)::integer
    into current_members
    from public.lobby_members
    where lobby_id = p_lobby_id;

  if current_members >= lobby_capacity then
    raise exception 'Lobby is full';
  end if;

  insert into public.lobby_members (lobby_id, user_id, member_role)
  values (p_lobby_id, current_user_id, 'player');
end;
$function$;

revoke all on function public.siha_join_lobby(uuid) from public, anon;
grant execute on function public.siha_join_lobby(uuid) to authenticated;