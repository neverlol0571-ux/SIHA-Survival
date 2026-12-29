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

The server uses only the Supabase publishable key and the connecting user's access token. It does not require or accept a service-role key.


## Server simulation core

The shared TypeScript domain module at src/game/simulation.ts is the first authoritative rules implementation. It creates a deterministic resource field, registers players, and resolves only server-issued actions:
- movement by one validated cardinal cell;
- harvesting a resource node at the player's server-owned position;
- building a shelter after checking server-owned inventory and occupancy.

The resolver returns an accepted/rejected result and a new world revision. It never accepts a client-supplied inventory, reward, or final position. A network host must call this resolver only after authenticating the connection and checking that the player belongs to the target session.

This module is a simulation core, not yet a deployed network server. The WebSocket transport needs a running host that authenticates JWTs, owns session instances, calls the resolver and broadcasts results.
