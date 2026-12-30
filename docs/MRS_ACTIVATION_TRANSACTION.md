# MRS activation transaction

`server/mods/mrs-activation.ts` defines the server-side activation coordinator. It does not execute WASM itself. A concrete `MRSRuntimeHost` must be supplied by a hardened WASM engine integration; without one, activation cannot proceed.

## Transaction order

1. Load and validate the pending server-owned mod state, including `activeInstalled` (the last successfully active set), and resolve the desired dependencies/capabilities.
2. Load the authoritative world snapshot.
3. Create an immutable local backup containing the exact MRS state and world snapshot. The backup has a SHA-256 manifest, private directory/file permissions, and bounded verification when read.
4. Compare the prior `activeInstalled` set with the desired enabled set. If a world-affecting mod is added, removed, disabled or updated, require a migration host with both old and new mod sets. It must return a structurally valid world with a strictly newer revision.
5. Persist the migrated world snapshot.
6. Ask the WASM runtime host to prepare the resolved mod set with explicit memory, fuel, output and wall-clock budgets.
7. Activate only at a simulation tick boundary.
8. Verify the runtime's active-set fingerprint, then commit the active fingerprint and clear `pendingRestart` with compare-and-swap.

## Failure behavior

If migration, preparation, activation or state commit fails, the coordinator asks the runtime host to restore the previous runtime using `activeInstalled` (including packages retained in quarantine) and restores the backup world using a new, higher database revision. It never rewinds the authoritative world revision. If automatic rollback itself fails, it raises `MRSActivationRollbackError` and preserves the backup for manual recovery.

Removed package directories are retained in quarantine with a name tied to the package directory and state revision. They are not immediately deleted, so a later rollback can recover the exact package bytes. A separate retention/garbage-collection policy is still required.

## Not yet implemented

- A concrete hardened WASM engine/runtime host. Node's plain WebAssembly API is not treated as a security sandbox.
- A bounded migration execution engine that verifies declared migration files and runs them in isolation.
- A simulation tick-boundary activation adapter wired to live game sessions.
- A public owner activation/rollback route and a distributed lock for multiple server processes.
- Automated end-to-end tests for failure injection and recovery.

Until these adapters exist and are verified, MRS install/update/enable/disable/remove only prepare desired state and leave it pending. The game must not claim a mod is active merely because it is installed.
