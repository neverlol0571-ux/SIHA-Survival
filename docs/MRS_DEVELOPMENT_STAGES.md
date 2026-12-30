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

**Status: activation-to-worker bridge implemented in code; secure production sandbox and live tick integration pending.**

- Private checksum-protected backups of the authoritative world and MRS state.
- `activeInstalled` snapshot of the last successfully activated mod set.
- Activation coordinator with world-change detection, bounded adapter contracts, simulation-boundary activation, fingerprint verification and rollback hooks.
- Added: a Rust/Wasmtime worker that compiles and validates modules, verifies the exact WASM SHA-256, instantiates one persistent guest per process, checks ABI version 1, and dispatches lifecycle operations 1–3 with a fresh 2,000,000 fuel budget per call.
- Added: `MRSWasmtimeRuntime`, which resolves installed immutable package entrypoints, computes the module hash independently of the archive hash, starts version-scoped workers, validates/prepares/initializes the guest, retains prior runtime sets for rollback, and exposes deterministic tick dispatch results to the server coordinator.
- Added: the activation bridge requires an injected simulation-boundary swap callback; there is no silent no-op activation.
- Added: bounded TypeScript worker process supervision with one serialized request stream per mod, UUID correlation, request deadlines, bounded stderr, reduced child environment, no shell, process liveness checks, and forced termination after protocol/timeout/process faults.
- Added: Rust framed worker mode compatible with the TypeScript IPC envelope, 2 MiB frame bounds, SHA-256 verification against the activated archive module hash, path confinement to a server-configured module root, Wasmtime compilation and ABI validation, prepared module identity binding, and bounded structured error responses.
- Added: `mrs-tick-bridge.ts` executes each active mod for a tick, validates the entire returned `commands` array against manifest-requested and owner-granted capabilities, rejects a mod's whole batch on validation failure, applies accepted batches atomically through the simulation adapter, and awaits world persistence before returning. A caller must broadcast only after this promise resolves.
- Still required: functional capability-checked host imports (world read/commands/events/storage remain fail-closed stubs), StoreLimits/table limits, OS-level sandbox/cgroups, migration worker, wiring this bridge into the live server mutation queue, server startup configuration, and failure-injection tests. This is a callable transaction bridge, not yet live multiplayer integration.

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

**Status: dependency resolution and migration gates exist; join-time server enforcement implemented; package delivery and client installation pending.**

- Dependency ordering, version ranges, conflicts and client package compatibility.
- Save schema migrations and rollback.
- Server/client package hash synchronization and modded/vanilla identity.
- Added: server loads the last activated MRS package set from durable state, derives a deterministic client-required manifest, includes its fingerprint and required package hashes in world snapshots, and rejects joins with missing, unexpected or mismatched client package reports. Vanilla sessions continue to accept an empty package report.
- Added: the current browser client explicitly reports an empty MRS package set, so it fails closed rather than silently joining a world that requires unavailable client mods.
- Still required: migration executor, signed client package delivery and installation, client-side package verification/runtime, multi-instance locks and integrated upgrade/downgrade recovery tests.

## Readiness rule

No MRS stage is declared production-ready until the relevant archive, database, runtime, recovery and multiplayer flows are tested together. Until the complete secure runtime and live simulation transaction are integrated and verified, installed mods remain pending and are never represented as production-ready.
