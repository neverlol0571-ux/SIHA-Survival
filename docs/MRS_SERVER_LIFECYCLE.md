# MRS server lifecycle and ownership state

The server's installed-mod state is separate from the uploaded archive store. It records a monotonically increasing revision, enabled package descriptors, owner grants, active-set fingerprint, world schema version and pending-restart state.

All install/enable/disable/remove/update operations are owner-only. Uploaded archives enter quarantine first; the trusted host validates the archive and signature before an install candidate can enter the installed set. The browser never writes this state directly.

`planMRSModChange` is a pure planning function:
- rejects non-owner requests and malformed persisted state;
- prevents disabling/removing a required dependency;
- resolves the full enabled dependency graph and requested capabilities;
- marks changes that affect custom world generation, maps, POIs or rules as migration-sensitive;
- returns a new revision with `pendingRestart`, without mutating the old state.

The caller must then, in one server-controlled workflow: acquire the per-server operation lock, create and verify a backup, persist the proposed revision with compare-and-swap, run any declared migration in a bounded sandbox, activate at a simulation tick boundary, and clear `pendingRestart` only after successful activation. On failure it restores the prior revision and backup.

The current function is a planning contract, not the complete archive installation, signature verification, migration executor, WASM runtime or persistence transaction.
