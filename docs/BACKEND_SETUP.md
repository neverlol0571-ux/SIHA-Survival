# SIHA Cloud Backend

## Provisioned project

- Name: `SIHA-Survival-Cloud`
- Region: `eu-north-1`
- Project ref: `vtqadnzyamxrcdifrxhj`
- API URL: `https://vtqadnzyamxrcdifrxhj.supabase.co`
- Current status at setup: `ACTIVE_HEALTHY`

The project was created with a quoted project creation cost of $0/month. This is the quoted project creation amount, not a guarantee that every future usage or plan charge is free.

## Client configuration

Copy `.env.example` to `.env.local` and set:

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`

The publishable key is intended for client applications. Never put a secret key, service-role key, database password, or other privileged credential in the browser, APK, or Git repository.

## Accounts

Supabase Auth handles account registration and password sign-in. The app helper in `src/backend/supabase.ts` registers email/password accounts and sends a username/display name as signup metadata. A database trigger creates the player's profile and initial cloud-save row after the Auth user is created.

Email confirmation behavior is controlled in Supabase Auth settings. If confirmation is enabled, a newly registered player must confirm their email before a password session is available.

## Database

The first migration creates:

- `player_profiles`: public player identity fields, not passwords.
- `cloud_saves`: per-user JSON save document.
- `game_lobbies`: lobby metadata.
- `lobby_members`: lobby membership.

RLS is enabled. Cloud saves are private to their owner. Lobby visibility is limited to members. The lobby membership read policy uses a security-definer helper to avoid recursive RLS evaluation.

## Realtime and match simulation

Lobby metadata can be used for session discovery and membership. Realtime notifications must be restricted to authorized users. Do not send sensitive account data over public channels.

Supabase Realtime is not a trusted real-time game simulation server. For competitive sessions, a separate trusted server process must validate game state and outcomes. Client-submitted outcomes are never authoritative.

## Current limitations

- The cloud project and initial database schema are provisioned.
- The HTML client helper is prepared, but the repository does not yet contain the complete game client or UI.
- Live registration/login has not yet been end-to-end tested from a running app.
- Realtime session channels and trusted game-service deployment are not yet implemented.
