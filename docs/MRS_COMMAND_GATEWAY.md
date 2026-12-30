# MRS authoritative command gateway

The MRS guest cannot mutate `SimulationWorld` or call `applyPlayerAction` directly. Its host imports must translate guest requests into the narrow command union implemented in `server/mods/mrs-command-gateway.ts`.

## Currently accepted commands

- `world.object.spawn`: register a bounded tree, rock, berry bush or POI at integer world coordinates. Requires the mod to be enabled and both requested and owner-granted `world.generate`.
- `world.object.remove`: remove an object by stable ID. Requires `world.replace` in both requested and owner-granted capability sets.
- `rules.override`: submit a scalar rule value in one of the explicit economy, survival, combat, building, progression or wipe namespaces. The matching domain capability must be requested and owner-granted.

All commands are schema-checked, coordinate-bounded and limited in metadata count/string size. Non-finite numeric values, unknown command types, invalid IDs and unapproved capabilities are rejected. The gateway returns a staged command; it does not mutate the world.

## Tick transaction requirements

1. Give each enabled mod a separate command batch for the current authoritative tick.
2. Enforce per-mod command, output and storage budgets before accepting a batch.
3. If a mod traps, exceeds fuel, times out or emits an invalid command, discard that mod's entire uncommitted batch.
4. Sort accepted batches by deterministic mod load order and sequence, not worker response arrival time.
5. Apply the complete validated transaction at the simulation tick boundary and persist the resulting world revision before acknowledging it.
6. Re-check object existence, ownership, uniqueness, engine invariants and effective server configuration during commit. Gateway validation is not a substitute for commit-time validation.

The current module provides capability-gated validation and stable ordering helpers only. It is not yet wired into `server/index.ts` or the simulation tick loop, and the world mutation commit adapter is still pending. Mods therefore cannot yet execute gameplay changes.


## Simulation adapter milestone

`server/mods/mrs-simulation-adapter.ts` adds a pure authoritative commit adapter:

- MRS objects are stored separately from built-in resource nodes and structures, with stable IDs and an owning mod ID.
- Rule overrides are stored with their source mod ID.
- Each mod's batch is staged against copies and applied atomically. If a command fails commit-time validation, the entire batch is rejected and the previous world is returned unchanged.
- A mod may remove only objects it owns.
- The adapter rechecks bounds, object-ID collisions, resource occupancy and structure occupancy at commit time.
- Accepted batches advance the world revision; the caller must persist the revision before broadcasting.

This adapter is not yet called from the live server's mutation queue, and no worker currently produces commands. It therefore establishes the simulation-side transaction boundary without claiming that live MRS gameplay execution is available. The next integration must acquire the lobby mutation queue, verify the active mod set and current tick, persist accepted revisions, then broadcast only after persistence succeeds.
