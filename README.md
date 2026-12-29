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
- [x] Dedicated Node.js WebSocket host with Supabase token verification, RLS lobby checks and in-memory authoritative sessions.
- [x] Lobby create/join flow requests a server session snapshot when the client is connected.
- [ ] Deploy the server behind TLS/WSS; persist sessions and restore them after restarts.
- [ ] Route browser movement/harvest/build inputs through the authoritative server and render server snapshots as the live game state.
- [ ] Full 3D game systems, assets, audio and native Android build.

## Run locally
1. Install Node.js 20.19+ or 22.12+.
2. Run `npm install`.
3. Copy `.env.example` to `.env.local`; set the Supabase URL and publishable key.
4. Run `npm run dev` for the browser client.
5. In a second terminal, set server-only `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `PORT`, then run `npm run dev:server`.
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


The dedicated server exposes `GET /health` and `/ws` (SIHA protocol v1). Its current lobby worlds are in-memory only and are not durable across server restarts. See [docs/GAME_SERVER_CONTRACT.md](docs/GAME_SERVER_CONTRACT.md) for the security boundary and remaining work.
