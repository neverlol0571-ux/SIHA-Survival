# MRS development stages

The six MRS stages are planned as substantial engineering milestones and are developed alongside the game foundation. A stage is not marked complete merely because its contracts or documentation exist; it must pass integrated server-side verification.

## Stage 1 — Archive format and manifest

**Status: foundation implemented; integrated verification pending.**

- `.mrs` archive profile and v2 manifest schema.
- Canonical manifest encoding with duplicate-key rejection, strict UTF-8/Unicode validation, SHA-256 payload digest and canonical Ed25519 signature encoding/verification.
- ZIP restrictions, path safety, file count and expansion limits.
- Version/API compatibility and manifest validation.

## Stage 2 — Server-side mod loader

**Status: management path implemented in code; end-to-end verification pending.**

- Quarantine intake and package validation.
- Install, update, enable, disable and remove planning.
- Owner-authenticated HTTP management routes.
- Durable Supabase desired-state revisions and audit records.
- Removed packages retained in revision-bound quarantine for recovery.

## Stage 3 — Runtime security and activation

**Status: transaction and backup foundations implemented; actual sandbox/runtime pending.**

- Private checksum-protected backups of the authoritative world and MRS state.
- `activeInstalled` snapshot of the last successfully activated mod set.
- Activation coordinator with world-change detection, bounded adapter contracts, simulation-boundary activation, fingerprint verification and rollback hooks.
- Added: a Rust/Wasmtime validator scaffold that checks mrs-wasm32-v1 imports and signatures, required exports, and the declared memory maximum without executing modules. Still required: the execution host with fuel metering, runtime resource limiters, no WASI/ambient filesystem/network access, deterministic host APIs, process isolation, and failure-injection tests.
- Still required: a concrete migration sandbox and live simulation tick-boundary integration.

## Stage 4 — World and map modification

**Status: manifest and capability contracts exist; world generation/POI runtime pending.**

- Custom maps, generators, biomes, sectors, POIs and world objects.
- Stable IDs and save compatibility for mod-created content.
- Server-side validation and owner permission gates.

## Stage 5 — Gameplay and rules modification

**Status: manifest and override contracts exist; runtime application pending.**

- Economy, resource multipliers, crafting, items, entities, NPCs, survival, combat, building, progression, events and server modes.
- Deterministic rule resolution and explicit capability grants.
- Engine invariants remain non-overridable.

## Stage 6 — Compatibility and persistence

**Status: dependency resolution and migration gates exist; full lifecycle pending.**

- Dependency ordering, version ranges, conflicts and client package compatibility.
- Save schema migrations and rollback.
- Server/client package hash synchronization and modded/vanilla identity.
- Still required: migration executor, client package delivery, join-time compatibility enforcement, multi-instance locks and integrated upgrade/downgrade recovery tests.

## Readiness rule

No MRS stage is declared production-ready until the relevant archive, database, runtime, recovery and multiplayer flows are tested together. Until Stage 3 has a real sandbox runtime, installed mods remain pending and are never represented as active.
