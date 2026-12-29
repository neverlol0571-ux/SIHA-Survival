drop policy if exists "Authenticated players can discover open lobbies" on public.game_lobbies;
create policy "Authenticated players can discover open lobbies"
on public.game_lobbies
for select
to authenticated
using (status = 'open');