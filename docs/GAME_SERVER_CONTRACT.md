# SIHA dedicated game server contract

## Responsibility split

Supabase provides identity, player profiles, cloud saves and lobby metadata. It is not the authoritative real-time simulation server.

The dedicated game server is responsible for:
- validating Supabase access tokens and deriving player identity from verified claims;
- checking lobby membership before joining a private session;
- creating and advancing authoritative world sessions;
- validating movement and interaction intents against world bounds, cooldowns and server-owned state;
- assigning monotonically increasing world revisions;
- broadcasting accepted state snapshots/events only to authorized session members;
- enforcing payload limits, rate limits, protocol compatibility and reconnect rules.

The client never submits a trusted position, inventory balance, resource reward or build result. It sends intent; the server decides the result.

## WebSocket transport

- Production transport: WSS only.
- Browser sends the SIHA v1 auth.authenticate envelope immediately after opening the socket. The JWT is in the first encrypted WebSocket message, never in the URL or logs.
- Server validates token signature, issuer, audience and expiry against Supabase's published signing keys/JWKS or a trusted verification library. Never trust a client-supplied user ID.
- Server answers auth.accepted or auth.rejected.
- Heartbeat interval defaults to 15 seconds.
- Client reconnect uses bounded exponential backoff; session state must be re-synchronized after reconnect.

## First session flow

1. Authenticate WebSocket.
2. Send session.join with a lobby ID.
3. Server checks lobby membership and capacity.
4. Server sends session.snapshot with world ID, revision, map bounds, player states and visible world objects.
5. Client sends player.input intents with sequence numbers.
6. Server validates and broadcasts accepted player.state and world events.
7. Client requests a fresh snapshot after a revision gap or reconnect.

## Required server response kinds

auth.accepted, auth.rejected, session.snapshot, player.state, world.event, server.ack, server.error, heartbeat.

## Implementation status

A Node.js WebSocket host now implements the first server slice in `server/index.ts`. It:
- exposes `GET /health` and WebSocket `/ws` using subprotocol `siha.v1`;
- verifies each access token with Supabase Auth `getUser(accessToken)`;
- checks lobby membership by querying `lobby_members` as the authenticated user, so the existing RLS policy applies;
- creates an in-memory authoritative world per lobby, registers the authenticated player, and sends a session snapshot;
- resolves `player.input` intents through the shared simulation module and broadcasts accepted state/events;
- enforces protocol envelopes, monotonic client sequence numbers, a 64 KiB payload ceiling, a per-connection message rate limit, origin allowlisting, and periodic token revalidation.

The browser now requests a server session after the user joins or creates a lobby. The server is source code only: it has not been deployed to a public host. Session worlds currently live in server memory and are lost on restart; durable world persistence, reconnect recovery, scaling across server instances, and full client-side authoritative rendering/input are still pending.

For authentication and lobby membership checks, the server uses the publishable key with the connecting user's access token. Durable world snapshots use a separate server-only `SUPABASE_SERVICE_ROLE_KEY` to call two narrowly scoped database RPC functions. That key must exist only in the server's secret environment: never put it in a `VITE_*` variable, browser bundle, repository, or client configuration. The RPC functions explicitly reject any JWT whose role is not `service_role`; direct table access is revoked from `anon` and `authenticated`, and RLS remains enabled.

Each accepted player action is serialized per in-memory lobby session and committed to the snapshot table before the server broadcasts the new state or acknowledges the action. Snapshot revisions only move forward, preventing an older revision from overwriting a newer one. Resource placement is deterministic from the world seed, so persistence stores only changed/depleted resource nodes instead of rewriting the full generated resource field on every action; the server reconstructs the base resource field when restoring a world. A lobby's world and player inventories are restored from the database after a server restart. This initial design assumes one active server process owns a lobby at a time; multi-instance distributed locking and conflict recovery are still pending.


## Server simulation core

The shared TypeScript domain module at src/game/simulation.ts is the first authoritative rules implementation. It creates a deterministic resource field, registers players, and resolves only server-issued actions:
- movement by one validated cardinal cell;
- harvesting a resource node at the player's server-owned position;
- building a shelter after checking server-owned inventory and occupancy.

The resolver returns an accepted/rejected result and a new world revision. It never accepts a client-supplied inventory, reward, or final position. A network host must call this resolver only after authenticating the connection and checking that the player belongs to the target session.

This module is a simulation core, not yet a deployed network server. The WebSocket transport needs a running host that authenticates JWTs, owns session instances, calls the resolver and broadcasts results.


### Durable world storage

Migration `202612300004_persist_lobby_world_snapshots.sql` creates `game_world_snapshots` and the restricted `siha_load_world_snapshot` / `siha_save_world_snapshot` RPCs. The server requires `SUPABASE_SERVICE_ROLE_KEY` in its private environment in addition to the publishable key. Store it in the hosting provider's secret manager; do not commit a real key. The server fails to start if the key is missing so it cannot silently run with volatile-only worlds.


## Connection failure and recovery policy

- A player transport disconnect is isolated to that player's WebSocket. Other players in the same lobby remain connected.
- The client must not silently reconnect. It asks: "Вас отключило от сервера. Хотите переподключиться к нему снова?" and reconnects only after explicit Yes.
- On reconnect, the client authenticates again with a fresh Supabase access token and rejoins its previously selected lobby. The server returns the authoritative persisted snapshot.
- If authoritative world persistence fails during a committed action, the server treats the cloud dependency as unavailable and closes active game sessions with close code 1012 and error code `UPSTREAM_UNAVAILABLE`. The client displays the server-side failure reason and does not offer a misleading player-only reconnect prompt.
- A disconnect caused by one player's network must never close the lobby for other players.

## Per-lobby resource multiplier

- Each lobby stores `resource_multiplier`, an integer from 1 through 100.
- The lobby owner selects it at creation; the database enforces the range.
- The authoritative simulation loads this setting from the trusted database record. Client messages cannot set or override it.
- Gathering yield is multiplied server-side. The same setting is the canonical multiplier to apply to future component, scrap, recycler, and construction-material reward systems.
- Current implementation affects the existing wood/stone/berry harvest loop. Component, scrap, recycler, and full construction systems are not implemented yet and must use the same server-side multiplier when added.


## Owner password gate for creating game servers (next implementation block)

- Server creation must go through a trusted HTTPS server endpoint, never a direct browser-side database insert.
- The owner credential is exactly 24 characters and must contain letters, digits, and special characters.
- The plaintext credential must be delivered to the owner once, never committed to Git, embedded in the web client, written to logs, or returned by later reads.
- The server verifies the credential using a server-side password hash and constant-time comparison. The stored verifier belongs only in server secrets or a protected server-side table.
- The creation endpoint must also verify the caller's Supabase access token and create the lobby under that authenticated identity.
- This gate is not yet wired into the current lobby creation form. Do not treat the current form as password-protected and do not issue the one-time owner credential until the trusted endpoint and secret storage are implemented.


## MRS world snapshot extensions

The authoritative `session.snapshot` payload now includes two additive fields:

- `mrs_objects`: array of mod-owned world objects with stable ID, kind, integer coordinates, owner mod ID and bounded metadata.
- `mrs_rule_overrides`: map of namespaced rule keys to scalar values and the mod ID that supplied each override.

Both fields are empty when the world has no MRS state, preserving compatibility with vanilla worlds. Clients must treat unknown future snapshot fields as additive and must not apply mod-supplied state as authoritative until the server has authenticated the active package set and delivered the matching package hashes. The server persists these fields as part of the world snapshot.

Important: snapshot serialization is wired, but MRS commands are not yet produced by a live WASM worker or applied by the live server mutation queue. This extension makes persisted MRS state visible in snapshots once such state exists; it does not mean mods are executable today.


## MRS join-time compatibility handshake

Before a player is attached to a lobby, the server loads the durable `activeInstalled` snapshot (the last successfully activated package set), not the desired/pending install list. It derives a sorted list of client-required packages containing package ID, semantic version and full archive SHA-256, and hashes that canonical list into a manifest fingerprint.

The client includes `mrs_packages` in `session.join`. The server rejects the join before detaching the player from any existing session if a required package is missing, a version/hash differs, or an unexpected package is reported. The rejection includes the required manifest, missing/mismatched/unexpected IDs and fingerprint. Vanilla worlds have an empty required set and accept an empty report.

The browser client currently reports an empty package set. This is intentional fail-closed behavior: it can join vanilla worlds, but cannot enter a world requiring client-side mods until client package download, signature/hash verification, installation and runtime support are implemented. The server does not trust a client's package report as executable code; it is only a compatibility claim checked against the activated server manifest.

The session caches the activated package set when first loaded. A future live activation coordinator must refresh/restart that session atomically; the current activation coordinator is not yet wired to live sessions. Package delivery and client-side execution remain pending.


## Live player presence

The authoritative server broadcasts `player.presence` when a player enters or leaves a lobby. A player's presence remains online while at least one authenticated socket for that account remains connected, so opening a second device/tab does not incorrectly mark the player offline. Clients keep a live player roster, update remote positions from `player.state`, and remove disconnected players. A fresh `session.snapshot` remains the source of truth after joining or reconnecting.


## Authoritative survival needs

Players have server-owned health, hunger and thirst values. The simulation advances needs using server ticks, not client timestamps. Hunger decreases once per 60 seconds, thirst once per 40 seconds; when either reaches zero, health decreases over time. Eating berries consumes one inventory item and restores hunger and thirst. These values are included in authoritative player state and durable world snapshots. This is the first survival loop slice; configurable server rates, water sources, temperature, death/respawn and UI bars remain follow-up work.


## Survival lifecycle, death, recovery and crafting

The server owns health, hunger, thirst, death and respawn state. When health reaches zero, carried wood, stone and berries are moved into a world drop bag at the player's last position; the player becomes inactive and cannot move or interact. Respawn becomes available after the server-side delay and returns the player to the world spawn with restored health and reduced food/water. Drop bags can be recovered by interacting on their tile; transfer and bag removal are one authoritative world mutation. Crafting now includes shelters and campfires with server-validated costs and occupied-cell checks. Snapshots persist drop bags and structures; clients receive them during join and subsequent world events.


### Snapshot migration compatibility

Older persisted snapshots predate the death/respawn fields and dropped-bag collection. On load, the server fills safe defaults (alive, zero deaths, no pending respawn, zero fractional survival timers, empty drop bags) before simulation resumes. This prevents existing worlds from being interpreted as dead or losing their previous inventory.


## Items, tools, crafting and progression

The authoritative inventory now supports wood, stone, berries, fiber, metal fragments, scrap and bandages. Legacy world snapshots are normalized when loaded so older saves retain their existing resource counts and receive zeroed new item slots. Harvesting supports resource-specific stone tools: a stone axe increases wood yield and a stone pickaxe increases stone, metal-fragment and scrap yield; both have server-owned durability. The server validates recipes and ingredient deductions for tools and bandages. Bandages restore health when health is below maximum. Harvesting, crafting and construction award experience; level progression is calculated by the simulation and cannot be submitted by the client.

The survival damage timer was also corrected: health loss begins only after hunger or thirst actually reaches zero, not retroactively for the entire elapsed interval.


## Water and player-owned storage

Procedural worlds now include finite water sources. Drinking is a server-authoritative action that consumes one unit from the source and restores thirst by 35, up to the normal maximum. Sources are part of the persisted world snapshot and are deterministically regenerated for older saves.

Players can construct a wooden chest for 12 wood and 4 stone. Each chest has 300 item slots in total and is owner-only in this milestone. Deposits and withdrawals are atomic server actions: the server validates item IDs, positive integer amounts, ownership, chest capacity and player inventory limits before committing both sides. Chest contents persist with the world and are included in snapshots/events. The current client exposes quick actions for drinking, building a chest and moving ten wood; a full touch-friendly storage interface and configurable item selection remain future UI work.
