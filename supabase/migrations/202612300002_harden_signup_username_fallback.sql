create or replace function public.siha_handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  chosen_username text;
begin
  chosen_username := coalesce(
    nullif(regexp_replace(coalesce(new.raw_user_meta_data ->> 'username', ''), '[^a-zA-Z0-9_]', '', 'g'), ''),
    'player_' || substr(replace(new.id::text, '-', ''), 1, 10)
  );

  if exists (
    select 1
    from public.player_profiles
    where lower(username) = lower(left(chosen_username, 24))
  ) then
    chosen_username := left(chosen_username, 13) || '_' ||
      substr(replace(new.id::text, '-', ''), 1, 10);
  end if;

  insert into public.player_profiles (user_id, username, display_name)
  values (
    new.id,
    left(chosen_username, 24),
    left(coalesce(new.raw_user_meta_data ->> 'display_name', chosen_username), 48)
  )
  on conflict (user_id) do nothing;

  insert into public.cloud_saves (user_id)
  values (new.id)
  on conflict (user_id) do nothing;

  return new;
end;
$function$;

revoke execute on function public.siha_handle_new_user() from public, anon, authenticated;