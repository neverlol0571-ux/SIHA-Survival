-- Durable server-owned MRS state and audit trail.
-- Only the trusted game-server process may read or mutate these records.

create table if not exists public.game_lobby_mod_states (
  lobby_id uuid primary key references public.game_lobbies(id) on delete cascade,
  revision bigint not null default 0 check (revision >= 0),
  state jsonb not null check (jsonb_typeof(state) = 'object'),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.game_lobby_mod_audit (
  id bigint generated always as identity primary key,
  lobby_id uuid not null references public.game_lobbies(id) on delete cascade,
  revision bigint not null check (revision > 0),
  actor_user_id uuid references auth.users(id) on delete set null,
  operation text not null check (operation in ('install','update','enable','disable','remove','rollback')),
  package_id text not null check (length(package_id) between 3 and 64),
  state_hash text not null check (state_hash ~ '^sha256:[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  unique (lobby_id, revision)
);

alter table public.game_lobby_mod_states enable row level security;
alter table public.game_lobby_mod_audit enable row level security;

revoke all on public.game_lobby_mod_states from public, anon, authenticated;
revoke all on public.game_lobby_mod_audit from public, anon, authenticated;
grant select, insert, update, delete on public.game_lobby_mod_states to service_role;
grant select, insert on public.game_lobby_mod_audit to service_role;
grant usage, select on sequence public.game_lobby_mod_audit_id_seq to service_role;

create or replace function public.siha_load_lobby_mod_state(p_lobby_id uuid)
returns table(revision bigint, state jsonb, updated_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  return query
    select s.revision, s.state, s.updated_at
    from public.game_lobby_mod_states s
    where s.lobby_id = p_lobby_id;
end;
$$;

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
  if p_expected_revision < 0 or jsonb_typeof(p_new_state) <> 'object' then
    raise exception 'invalid mod state' using errcode = '22023';
  end if;
  if p_operation not in ('install','update','enable','disable','remove','rollback') then
    raise exception 'invalid operation' using errcode = '22023';
  end if;
  if p_package_id is null or length(p_package_id) not between 3 and 64 or
     p_state_hash is null or p_state_hash !~ '^sha256:[a-f0-9]{64}
    raise exception 'invalid audit metadata' using errcode = '22023';
  end if;

  insert into public.game_lobby_mod_states(lobby_id, revision, state, updated_by, updated_at)
  values (p_lobby_id, 0, '{"schemaVersion":1,"revision":0,"activeSetFingerprint":null,"worldSchemaVersion":1,"installed":[],"pendingRestart":false,"lastChangedAt":null}'::jsonb, null, now())
  on conflict (lobby_id) do nothing;

  update public.game_lobby_mod_states
  set revision = p_expected_revision + 1,
      state = p_new_state,
      updated_by = p_actor_user_id,
      updated_at = now()
  where lobby_id = p_lobby_id and revision = p_expected_revision
  returning revision into next_revision;

  if next_revision is null then
    return false;
  end if;

  insert into public.game_lobby_mod_audit(
    lobby_id, revision, actor_user_id, operation, package_id, state_hash
  ) values (
    p_lobby_id, next_revision, p_actor_user_id, p_operation, p_package_id, p_state_hash
  );
  return true;
end;
$$;

revoke all on function public.siha_load_lobby_mod_state(uuid) from public, anon, authenticated;
revoke all on function public.siha_commit_lobby_mod_state(uuid,bigint,jsonb,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.siha_load_lobby_mod_state(uuid) to service_role;
grant execute on function public.siha_commit_lobby_mod_state(uuid,bigint,jsonb,uuid,text,text,text) to service_role;
 then
    raise exception 'invalid audit metadata' using errcode = '22023';
  end if;

  insert into public.game_lobby_mod_states(lobby_id, revision, state, updated_by, updated_at)
  values (p_lobby_id, 0, '{"schemaVersion":1,"revision":0,"activeSetFingerprint":null,"worldSchemaVersion":1,"installed":[],"pendingRestart":false,"lastChangedAt":null}'::jsonb, null, now())
  on conflict (lobby_id) do nothing;

  update public.game_lobby_mod_states
  set revision = p_expected_revision + 1,
      state = p_new_state,
      updated_by = p_actor_user_id,
      updated_at = now()
  where lobby_id = p_lobby_id and revision = p_expected_revision
  returning revision into next_revision;

  if next_revision is null then
    return false;
  end if;

  insert into public.game_lobby_mod_audit(
    lobby_id, revision, actor_user_id, operation, package_id, state_hash
  ) values (
    p_lobby_id, next_revision, p_actor_user_id, p_operation, p_package_id, p_state_hash
  );
  return true;
end;
$$;

revoke all on function public.siha_load_lobby_mod_state(uuid) from public, anon, authenticated;
revoke all on function public.siha_commit_lobby_mod_state(uuid,bigint,jsonb,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.siha_load_lobby_mod_state(uuid) to service_role;
grant execute on function public.siha_commit_lobby_mod_state(uuid,bigint,jsonb,uuid,text,text,text) to service_role;
