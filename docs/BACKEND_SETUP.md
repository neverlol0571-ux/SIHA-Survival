# Backend setup

Project: `SIHA-Survival-Cloud`  
Project ref: `vtqadnzyamxrcdifrxhj`  
Region: `eu-north-1`

Copy `.env.example` to `.env.local`, then set:
- `VITE_SUPABASE_URL=https://vtqadnzyamxrcdifrxhj.supabase.co`
- `VITE_SUPABASE_PUBLISHABLE_KEY=<project publishable key>`

Use only the publishable key in browser builds. Never expose a service-role or secret key.

The database has `player_profiles`, `cloud_saves`, `game_lobbies`, and `lobby_members`, all with RLS enabled. Signup creates a profile and initial save via trigger; lobby creation adds its creator as owner.

The HTML client wires email signup/sign-in, profile lookup, cloud save/load and open-lobby creation/listing. These still need end-to-end verification with a configured browser build and test account. Email confirmation depends on Supabase Auth settings.

Supabase Realtime is not a trusted simulation server. Shared multiplayer state must be validated by a dedicated server/service.

## Signup hardening

The signup trigger sanitizes usernames and, if a requested name is already in use, derives a unique fallback from the new user's ID. Direct execution of the trigger function is revoked from `PUBLIC`, `anon`, and `authenticated`; it is intended to run only through the Auth trigger. The function keeps an empty `search_path` and uses schema-qualified table references.

This reduces duplicate-name signup failures. End-to-end signup still needs verification with a test account; no test account is created automatically.


## Lobby joining

Open lobbies can be listed by authenticated clients. Joining is performed through the `siha_join_lobby(uuid)` database function, which locks the lobby row, checks that the lobby is open, enforces capacity, and inserts the authenticated user as a player. Execute permission is granted only to the `authenticated` role; the function uses an empty search path and schema-qualified objects.

This creates a safe lobby-membership primitive. It does not yet create a real-time simulation session or synchronize player movement.
