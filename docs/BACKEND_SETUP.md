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


## Dedicated game server

The server runs separately from the Vite browser client. For local development, set these server-only variables in the server process environment:

- `SUPABASE_URL=https://vtqadnzyamxrcdifrxhj.supabase.co`
- `SUPABASE_PUBLISHABLE_KEY=<project publishable key>`
- `SUPABASE_SERVICE_ROLE_KEY=<server-only service role key>`
- `PORT=3001`
- `ALLOWED_ORIGINS=http://localhost:5173`

The service-role key is needed only by the server to call the restricted world snapshot RPCs. Do not put it in `.env.local` variables prefixed with `VITE_`, browser JavaScript, an APK, or GitHub. Set it in the server host's secret manager. The server verifies players with their own access tokens and checks lobby membership under RLS; it uses the privileged key only for snapshot persistence.

The server provides `GET /health` and WebSocket `/ws` using subprotocol `siha.v1`. A Dockerfile is included for container-based hosting. The image is not deployed by this repository, and no hosting provider or paid server has been selected.

World snapshots are written before successful action acknowledgements and restored when the server starts a lobby session. The initial implementation is single-process per lobby; do not run multiple independent server replicas against the same lobbies until distributed session ownership is implemented.


## MRS mod management

The dedicated server supports owner-only MRS management routes under `/admin/lobbies/{lobbyId}/mods`. Configure `MRS_STORAGE_ROOT` on a persistent server volume and `MRS_TRUSTED_PUBLISHER_KEYS_JSON` as a JSON object mapping publisher key IDs to Ed25519 PEM public keys. Only public verification keys belong here; mod authors keep private signing keys outside the game server. The API checks the caller's Supabase token and `lobby_members.member_role = owner`. The service-role key remains server-only. MRS database state is stored in `game_lobby_mod_states` with an atomic audit trail in `game_lobby_mod_audit`.
