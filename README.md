# SIHA Survival

Mobile-first browser survival game prototype with a replaceable client and language-neutral protocol.

## Current implementation
- [x] Architecture, native-port strategy and versioned protocol.
- [x] Supabase project provisioned; account/profile/save/lobby tables have RLS enabled.
- [x] Responsive HTML game shell with keyboard/touch movement, resource collection and quest progress.
- [x] Client-side email registration/sign-in, profile lookup, cloud save/load and lobby create/list wired.
- [ ] Browser end-to-end authentication and cloud-save verification.
- [x] Authoritative survival simulation core for movement, harvesting and shelter construction.\n- [x] Authenticated WebSocket client transport with heartbeat and reconnect handling.\n- [ ] Dedicated server host, JWT verification and live session synchronization.
- [ ] Full 3D game systems, assets, audio and native Android build.

## Run locally
1. Install Node.js 20.19+ or 22.12+.
2. Run `npm install`.
3. Copy `.env.example` to `.env.local`; set the Supabase URL and publishable key.
4. Run `npm run dev`.

Without cloud configuration, the exploration game still runs offline.

Never place a service-role/secret key in browser code, APKs or source control. Supabase Realtime is transport, not a trusted simulation server.
- [x] Shared world-coordinate model for the 2D map and 3D gameplay views.
- [x] Renderer interface contract and configurable graphics preset model (Minimum–Ultra + Custom).
- [ ] Production 2D world map renderer with pan/zoom and map layers.
- [ ] Production 3D gameplay renderer, world assets, animation and interaction.
- [ ] In-game graphics settings UI wired to both renderers.

Server contract and simulation boundary: [docs/GAME_SERVER_CONTRACT.md](docs/GAME_SERVER_CONTRACT.md).\n\nSee [docs/RENDERING_ARCHITECTURE.md](docs/RENDERING_ARCHITECTURE.md) for the agreed design.
