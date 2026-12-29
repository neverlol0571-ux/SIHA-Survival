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