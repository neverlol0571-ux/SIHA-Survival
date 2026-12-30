# SIHA Survival

Mobile-first browser survival game prototype with a replaceable client and language-neutral protocol.

## Current implementation
- [x] Architecture, native-port strategy and versioned protocol.
- [x] Supabase project provisioned; account/profile/save/lobby tables have RLS enabled.
- [x] Responsive HTML game shell with keyboard/touch movement, resource collection and quest progress.
- [x] Client-side email registration/sign-in, profile lookup, cloud save/load and lobby create/list wired.
- [ ] Browser end-to-end authentication and cloud-save verification.
- [x] Authoritative survival simulation core for movement, harvesting and shelter construction.
- [x] Authenticated WebSocket client transport with heartbeat and reconnect handling.
- [x] Dedicated Node.js WebSocket host with Supabase token verification and RLS lobby checks.
- [x] Durable authoritative lobby snapshots, revision-safe writes and restore after server restart.
- [x] Lobby create/join flow requests a server session snapshot when the client is connected.
- [ ] Deploy the server behind TLS/WSS; persist sessions and restore them after restarts.
- [ ] Route browser movement/harvest/build inputs through the authoritative server and render server snapshots as the live game state.
- [ ] Full 3D game systems, assets, audio and native Android build.

## Run locally
1. Install Node.js 20.19+ or 22.12+.
2. Run `npm install`.
3. Copy `.env.example` to `.env.local`; set the Supabase URL and publishable key.
4. Run `npm run dev` for the browser client.
5. In a second terminal, set server-only `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and `PORT`, then run `npm run dev:server`. The service-role key is a secret: keep it only in the server environment and never in `VITE_*` variables or source control.
6. Set `VITE_GAME_SERVER_URL=ws://localhost:3001/ws` in `.env.local` for local server testing. In production, use a TLS-terminated reverse proxy and `wss://...`; set `ALLOWED_ORIGINS` to the exact browser origin(s).

Without cloud configuration, the exploration game still runs offline.

Never place a service-role/secret key in browser code, APKs or source control. Supabase Realtime is transport, not a trusted simulation server.
- [x] Shared world-coordinate model for the 2D map and 3D gameplay views.
- [x] Renderer interface contract and configurable graphics preset model (Minimum–Ultra + Custom).
- [ ] Production 2D world map renderer with pan/zoom and map layers.
- [ ] Production 3D gameplay renderer, world assets, animation and interaction.
- [ ] In-game graphics settings UI wired to both renderers.

Server contract and simulation boundary: [docs/GAME_SERVER_CONTRACT.md](docs/GAME_SERVER_CONTRACT.md).

See [docs/RENDERING_ARCHITECTURE.md](docs/RENDERING_ARCHITECTURE.md) for the agreed design.


The dedicated server exposes `GET /health` and `/ws` (SIHA protocol v1). Lobby worlds are stored in Supabase snapshots and restored after server restarts. The current server design assumes a single active server process owns each lobby; distributed multi-instance locking remains future work. See [docs/GAME_SERVER_CONTRACT.md](docs/GAME_SERVER_CONTRACT.md) for the security boundary and remaining work.


The dedicated server can be containerized with the included `Dockerfile`. Configure its Supabase credentials and exact browser origins as server-side environment secrets before deploying. The container is a deployment artifact only; it is not automatically hosted by GitHub.

## Server settings and MineReal_Studio mods

The server configuration contract is defined in `src/game/server-config.ts`: map sectors from 3×3 to 12×12, separate economy multipliers, survival/combat/building/team/progression/access/operations settings, and a 1–120 day wipe interval. The `.MRS` v2 package contract and server-side archive loader are present, including signature/hash validation, quarantine install/update, owner-authenticated management routes, and durable Supabase state. The MRS activation transaction and backup/rollback coordinator are also present as integration contracts. The Rust Wasmtime component currently validates module ABI shape only; it does not execute mods. See [the six MRS development stages](docs/MRS_DEVELOPMENT_STAGES.md), [the MRS WASM ABI](docs/MRS_WASM_ABI.md), and [the server configuration and MRS platform design](docs/SERVER_CONFIGURATION_AND_MRS.md). A production sandbox runtime, migration executor, client package delivery, and end-to-end verification are still outstanding.

The main menu attributes the project to **MineReal_Studio**.
