alter table public.game_lobbies
  add column if not exists resource_multiplier integer not null default 1;

alter table public.game_lobbies
  drop constraint if exists game_lobbies_resource_multiplier_check;

alter table public.game_lobbies
  add constraint game_lobbies_resource_multiplier_check
  check (resource_multiplier between 1 and 100);
