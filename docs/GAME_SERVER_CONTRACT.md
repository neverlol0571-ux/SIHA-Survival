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

The browser WebSocket client and transport contract are being added independently of the server implementation. A working connection requires a deployed server that implements this contract. The Supabase project alone does not provide that simulation endpoint.


## Server simulation core

The shared TypeScript domain module at src/game/simulation.ts is the first authoritative rules implementation. It creates a deterministic resource field, registers players, and resolves only server-issued actions:
- movement by one validated cardinal cell;
- harvesting a resource node at the player's server-owned position;
- building a shelter after checking server-owned inventory and occupancy.

The resolver returns an accepted/rejected result and a new world revision. It never accepts a client-supplied inventory, reward, or final position. A network host must call this resolver only after authenticating the connection and checking that the player belongs to the target session.

This module is a simulation core, not yet a deployed network server. The WebSocket transport needs a running host that authenticates JWTs, owns session instances, calls the resolver and broadcasts results.
