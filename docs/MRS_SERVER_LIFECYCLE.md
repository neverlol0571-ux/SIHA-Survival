# MRS server lifecycle and ownership state

The server's installed-mod state is separate from the uploaded archive store. It records a monotonically increasing revision, enabled package descriptors, owner grants, active-set fingerprint, world schema version and pending-restart state.

All install/enable/disable/remove/update operations are owner-only. Uploaded archives enter quarantine first; the trusted host validates the archive and signature before an install candidate can enter the installed set. The browser never writes this state directly.

`server/mods/mrs-loader.ts` now implements server-side archive intake: ZIP central-directory parsing, path and entry validation, decompression bounds, CRC-32 checks, manifest validation, payload SHA-256 recomputation, Ed25519 publisher verification, quarantine staging, private package storage and compare-and-swap hooks for install/update. Removal uses a reversible move into quarantine before the state commit. The loader never executes WASM during installation.

`planMRSModChange` is a pure planning function:
- rejects non-owner requests and malformed persisted state;
- prevents disabling/removing a required dependency;
- resolves the full enabled dependency graph and requested capabilities;
- marks changes that affect custom world generation, maps, POIs or rules as migration-sensitive;
- supports install, update, enable, disable and remove plans;
- returns a new revision with `pendingRestart`, without mutating the old state.

The loader callbacks are not yet exposed through an authenticated admin endpoint. The caller must hold a per-server operation lock and then, in one server-controlled workflow: acquire the per-server operation lock, create and verify a backup, persist the proposed revision with compare-and-swap, run any declared migration in a bounded sandbox, activate at a simulation tick boundary, and clear `pendingRestart` only after successful activation. On failure it restores the prior revision and backup.

The loader implements archive verification and package storage, but the complete authenticated management API, backup/migration executor, isolated WASM runtime, activation supervisor and production persistence adapter remain outstanding. The state commit callback must be durable compare-and-swap and must not be callable by browser clients.
