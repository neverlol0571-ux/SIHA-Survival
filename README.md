# SIHA Survival

A mobile-first first-person survival game project designed around a replaceable client and a stable, language-neutral game/network contract.

## Foundation status

- [x] Architecture and native-port strategy documented.
- [x] Versioned transport-neutral protocol contract defined.
- [ ] Supabase project provisioned and connected.
- [ ] Authentication and account profile flow deployed.
- [ ] Lobby/session synchronization implemented and verified.
- [ ] Playable game systems and native Android build.

## Core principle

The HTML client is the first client only. Game rules and authoritative state belong behind a stable protocol. Future clients in C++, C#, Rust, Python, Kotlin, or other languages can interoperate without changing the server contract.

## Repository layout

- `docs/ARCHITECTURE.md` — system boundaries and migration strategy.
- `docs/NETWORK_PROTOCOL.md` — versioned message contract.
- `docs/NATIVE_PORTING.md` — HTML-to-native APK roadmap.
- `protocol/protocol-v1.schema.json` — machine-readable envelope schema.
- `src/shared/protocol.ts` — shared protocol representation.

## Backend

The intended backend is a dedicated Supabase project named `SIHA-Survival-Cloud`. It has **not** been provisioned or connected yet. Never place a service-role or secret key in browser/mobile code. Client applications may use only the publishable key and authenticated user sessions.

Supabase provides identity, persistence, lobby metadata, and realtime transport. It is not by itself a dedicated authoritative real-time game simulation server. Competitive game state must be validated by trusted server-side code.

## Development

The initial repository foundation is backend-agnostic so local development remains possible before cloud credentials and project provisioning are complete.
