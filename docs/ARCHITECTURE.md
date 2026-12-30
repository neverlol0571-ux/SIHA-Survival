# SIHA Survival — Architecture

## System map

```text
HTML / Web client                 Native Android client (future)
        |                                      |
        +-------------- Client SDK ------------+
                           |
                  Versioned HTTPS / WSS API
                           |
              Authentication + API gateway
                           |
             Trusted game/session service layer
                |             |             |
             Supabase       Realtime     Object Storage
             Auth/DB       lobby/events   assets/patches
                |
          PostgreSQL + RLS
```

The client never connects with privileged credentials. It authenticates, then sends typed requests. The server validates identity, ownership, schema, rate limits, session membership, and state transitions before accepting changes.

## Replaceable client

HTML is the first client only. Keep UI, input, rendering, audio, and platform-specific code outside the game-domain contract.

- `presentation`: menus, HUD, settings, accessibility.
- `input`: keyboard, touch, controller mappings.
- `render`: web renderer now; native renderer later.
- `game-domain`: portable data types and rules without DOM/browser APIs.
- `network`: transport adapter implementing protocol v1.
- `platform`: storage, lifecycle, permissions, telemetry adapters.

Do not let DOM objects, browser events, or Supabase SDK objects leak into the domain model.

## Native migration

A native Android application can replace the web presentation layer while retaining the same protocol and backend:

- C++: performance-sensitive engine/core modules through JNI or a native engine.
- C#: Unity/.NET-oriented client option.
- Rust: portable domain, simulation, or networking libraries with C ABI/JNI bindings.
- Kotlin/Java: Android lifecycle, permissions, secure storage, and APK packaging.
- Python: tooling, content pipelines, test harnesses, and build scripts; not the preferred latency-critical mobile runtime.

These languages are alternatives or isolated modules, not a requirement to combine all of them. The protocol is the compatibility boundary.

## Backend responsibilities

Supabase:
- account registration, sign-in, session refresh, account recovery;
- player profile and cloud-save persistence;
- lobby and matchmaking metadata;
- private realtime channels for lobby/session notifications;
- object storage for versioned game assets and patch metadata.

Trusted Node.js WebSocket service:
- validates Supabase access tokens and lobby membership;
- controls authoritative session state and resolves player commands;
- serializes mutations per lobby, enforces rate limits and protocol sequence numbers;
- persists accepted world revisions before broadcasting acknowledgements;
- restores world snapshots after a process restart.

Supabase PostgreSQL stores durable lobby world snapshots through restricted server-only RPC functions. The snapshot table has RLS enabled, direct access revoked from browser roles, and the RPC functions accept only service-role JWTs. A server-only service-role key is required for this persistence path and must never enter a client bundle.

The first deployment model assigns each lobby to one active server process. Distributed ownership/locking is required before horizontally scaling multiple game-server instances.

Realtime is a delivery mechanism, not proof that a client-supplied event is true. Do not treat client messages as authoritative.

## Data flow

1. Client signs in with Supabase Auth.
2. Client obtains an access token from the SDK.
3. Client calls the API over HTTPS with the token.
4. Server verifies the token and checks authorization.
5. Server validates the request and persists allowed changes.
6. Realtime notifies authorized session members.
7. Clients reconcile server state and show connection/retry status.

For continuous action updates, use a dedicated game transport/service when required; do not write every frame to Postgres.

## Reliability

- HTTPS/WSS only in production.
- Explicit states: disconnected, connecting, authenticated, joining, connected, reconnecting.
- Exponential backoff with jitter and bounded retries.
- Sequence numbers, request IDs, protocol version, and idempotency keys.
- Server acknowledgement for important state changes.
- Client-side prediction is visual only; server reconciliation wins.
- Queue only safe, idempotent offline actions.

## Security

- Enable RLS on every exposed table.
- Policies scope rows to authenticated owners or authorized session members.
- Never ship service-role/secret keys in HTML, APK, desktop builds, or source control.
- Do not use editable user metadata as an authorization source.
- Validate payload sizes, types, rates, ownership, and state transitions server-side.


## Unified 2D map and 3D gameplay

SIHA uses one world model and two views. The 2D top-down map is the strategic overview and the 3D renderer is the primary gameplay view. Both consume the same world IDs, X/Y/Z coordinates, object IDs, seed and revision. See [RENDERING_ARCHITECTURE.md](RENDERING_ARCHITECTURE.md).

Renderer implementations are replaceable adapters. Graphics presets and normalized settings live outside the renderer so web and future native clients can share the same settings contract.

## Server configuration and MRS extension runtime

The complete typed server-settings contract is in `src/game/server-config.ts`; it is designed to be validated by the trusted host and persisted per server. World dimensions are sector-based (3×3 through 12×12) so the engine can stream sectors rather than eagerly load the entire largest map. Wipe scheduling is a persisted UTC operation with a unique generation ID and pre-wipe backup requirement.

MineReal_Studio's `.MRS` format is a versioned mod package, not arbitrary executable code. Its manifest contract is in `src/mods/mrs-manifest.ts`. Mods are intended to run in a deterministic, resource-limited server sandbox and may register custom maps, points of interest, mechanics, entities, items, recipes, assets and server rule overrides when the owner grants the corresponding permissions. The resolved modded ruleset is authoritative on the server and is shared with clients as read-only session metadata. Mod IDs, versions, content hashes and API compatibility are part of save compatibility. The archive loader, sandbox runtime, signature verification, UI and migration pipeline are not yet implemented.
