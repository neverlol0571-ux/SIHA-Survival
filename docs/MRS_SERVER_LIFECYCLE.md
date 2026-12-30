# MRS server lifecycle and ownership state

The server's installed-mod state is separate from the uploaded archive store. It records a monotonically increasing revision, desired installed package descriptors, the exact `activeInstalled` package snapshot from the last successful activation, owner grants, active-set fingerprint, world schema version and pending-restart state.

All install/enable/disable/remove/update operations are owner-only. Uploaded archives enter quarantine first; the trusted host validates the archive and signature before an install candidate can enter the installed set. The browser never writes this state directly.

`server/mods/mrs-loader.ts` now implements server-side archive intake: ZIP central-directory parsing, path and entry validation, decompression bounds, CRC-32 checks, manifest validation, payload SHA-256 recomputation, Ed25519 publisher verification, quarantine staging, private package storage and compare-and-swap hooks for install/update. Removal uses a reversible move into quarantine before the state commit. The quarantine tombstone is tied to the package directory and state revision and is retained for recovery; cleanup is a separate retention task. The loader never executes WASM during installation.

`planMRSModChange` is a pure planning function:
- rejects non-owner requests and malformed persisted state;
- prevents disabling/removing a required dependency;
- resolves the full enabled dependency graph and requested capabilities;
- marks changes that affect custom world generation, maps, POIs or rules as migration-sensitive;
- supports install, update, enable, disable and remove plans;
- returns a new revision with `pendingRestart`, without mutating the old state.

`server/mods/mrs-persistence.ts` connects this state contract to Supabase through service-role-only RPCs. The database migration `20261230002744_add_mrs_server_state` has been applied to the configured cloud project. It adds `game_lobby_mod_states` and `game_lobby_mod_audit`, with row-level security enabled and direct table access revoked from `anon` and `authenticated`. Compare-and-swap revision commits and their audit entry are atomic. A live permission query confirmed that only `service_role` can execute the MRS RPCs; `anon` and `authenticated` cannot read the state table or call the RPCs.

`server/mods/mrs-admin-api.ts` exposes owner-authenticated management routes under `/admin/lobbies/{lobbyId}/mods`: GET lists the installed set, POST with `?action=install` or `?action=update` accepts a raw `.MRS` archive, PATCH enables/disables a package, and DELETE removes it. Every route verifies the Supabase bearer token and the lobby owner membership (`member_role = owner`), checks browser origin allowlisting, and serializes changes with a per-lobby lock. The installer receives explicit owner-approved capabilities through `x-mrs-capabilities`; the uploaded package ID is bound to the `x-mrs-package-id` header. The server reads trusted publisher PEM public keys from `MRS_TRUSTED_PUBLISHER_KEYS_JSON` and stores package bytes under `MRS_STORAGE_ROOT`.

Before actual activation, the future runtime supervisor must: acquire a distributed per-server operation lock, create and verify a backup, persist the proposed revision with compare-and-swap, run any declared migration in a bounded sandbox, activate at a simulation tick boundary, and clear `pendingRestart` only after successful activation. On failure it must restore the prior revision and backup. The current management API only prepares desired state and deliberately leaves activation pending.

Archive verification, package storage, durable state persistence and an owner-authenticated management API are now present as code. `server/mods/mrs-backup.ts` now writes immutable checksum-protected backups of the pending MRS state and authoritative world. `server/mods/mrs-activation.ts` now defines a fail-closed activation transaction: resolve the desired set, compare it with `activeInstalled`, require migrations for world-affecting additions/updates/removals/disables, back up first, prepare a bounded runtime, activate at a simulation boundary, verify the fingerprint, and commit the active snapshot. On failure it asks the runtime to restore the previous active set and restores the world with a newer revision. Removed package archives are retained in quarantine, and a revision-bound restore helper is available.

The actual WASM engine host, bounded migration executor, live simulation-boundary adapter, activation/rollback admin route, distributed locks across multiple server replicas, and production end-to-end verification remain outstanding. The coordinator is an integration contract, not evidence that mods can execute today. The state commit callback must be durable compare-and-swap and must not be callable by browser clients.
