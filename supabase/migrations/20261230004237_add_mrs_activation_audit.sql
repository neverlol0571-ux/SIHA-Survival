-- Track completed MRS activations distinctly and initialize the active package snapshot.
alter table public.game_lobby_mod_audit
  drop constraint if exists game_lobby_mod_audit_operation_check;
alter table public.game_lobby_mod_audit
  add constraint game_lobby_mod_audit_operation_check
  check (operation in ('install','update','enable','disable','remove','rollback','activate'));

create or replace function public.siha_commit_lobby_mod_state(
  p_lobby_id uuid,
  p_expected_revision bigint,
  p_new_state jsonb,
  p_actor_user_id uuid,
  p_operation text,
  p_package_id text,
  p_state_hash text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  next_revision bigint;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_lobby_id is null or p_expected_revision is null or p_expected_revision < 0
     or p_new_state is null or jsonb_typeof(p_new_state) <> 'object' then
    raise exception 'invalid mod state' using errcode = '22023';
  end if;
  if p_operation not in ('install','update','enable','disable','remove','rollback','activate') then
    raise exception 'invalid operation' using errcode = '22023';
  end if;
  if p_package_id is null or length(p_package_id) not between 3 and 64
     or p_state_hash is null or p_state_hash !~ '^sha256:[a-f0-9]{64}$' then
    raise exception 'invalid audit metadata' using errcode = '22023';
  end if;

  insert into public.game_lobby_mod_states(lobby_id, revision, state, updated_by, updated_at)
  values (
    p_lobby_id, 0,
    '{"schemaVersion":1,"revision":0,"activeSetFingerprint":null,"worldSchemaVersion":1,"installed":[],"activeInstalled":[],"pendingRestart":false,"lastChangedAt":null}'::jsonb,
    null, now()
  )
  on conflict (lobby_id) do nothing;

  update public.game_lobby_mod_states
  set revision = p_expected_revision + 1,
      state = p_new_state,
      updated_by = p_actor_user_id,
      updated_at = now()
  where lobby_id = p_lobby_id and revision = p_expected_revision
  returning revision into next_revision;

  if next_revision is null then return false; end if;

  insert into public.game_lobby_mod_audit(
    lobby_id, revision, actor_user_id, operation, package_id, state_hash
  ) values (
    p_lobby_id, next_revision, p_actor_user_id, p_operation, p_package_id, p_state_hash
  );
  return true;
end;
$$;
