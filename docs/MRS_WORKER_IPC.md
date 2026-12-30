# MRS worker IPC v1

This protocol is the bounded transport boundary between the TypeScript game server and a separately supervised Rust/Wasmtime worker. The process supervisor and an activation adapter now exist in code; OS sandboxing and live tick integration are still required before production activation.

## Framing

Each message is one frame:

1. Four-byte unsigned big-endian payload length.
2. Exactly that many bytes of UTF-8 JSON.

The payload length must be between 1 byte and 2 MiB. A receiver must support partial headers, partial bodies and multiple complete frames. Invalid UTF-8, malformed JSON, invalid envelopes, oversized frames or EOF with a partial frame are fatal protocol errors. The caller must close the channel and treat the worker as unhealthy; it must not attempt to resynchronize inside an untrusted byte stream.

## Request envelope

- protocol: `mrs-worker-ipc-v1`
- requestId: UUID, unique for the lifetime of the worker process
- operation: validate | prepare | dispatch | shutdown
- serverId: UUID
- modId: namespaced package identifier
- expectedModuleSha256: 64-character hexadecimal SHA-256 digest
- payload: operation-specific JSON value

The worker must independently open the module from a server-controlled package path, recompute SHA-256 and compare it with expectedModuleSha256 before validation or instantiation. The client must never supply an arbitrary filesystem path.

## Response envelope

- protocol: `mrs-worker-ipc-v1`
- requestId: exact request correlation identifier
- ok: boolean
- result: present only for success
- error: on failure, a stable code and bounded message (maximum 512 characters)

Unknown protocol versions, request IDs, operations, envelope fields and response shapes are rejected by both the TypeScript boundary and Rust request decoder. The TypeScript framing decoder validates envelope shape and enforces byte limits. The TypeScript process supervisor now enforces one outstanding request per mod instance, request correlation, deadlines, process liveness, bounded stderr and fail-closed termination on protocol errors. It starts the configured executable with a fixed `worker` argument plus the server-controlled module root, no shell, a private working directory and a deliberately reduced environment.

## Isolation requirements before production use

- Run the worker under a dedicated unprivileged OS identity.
- No network namespace access, no inherited secrets, no writable game/server directories.
- Read-only access only to the exact immutable package selected by the server.
- Dedicated private temporary directory with quotas; no host filesystem paths are exposed to guest code.
- Apply OS memory, CPU, process-count and file-descriptor limits in addition to Wasmtime Fuel/StoreLimits.
- Kill and replace the worker process after a trap, fuel exhaustion, protocol violation, timeout or resource-limit event. Never reuse a possibly corrupted Store.
- Each mod gets its own Store/instance and bounded storage namespace. A worker crash suspends only that mod; the simulation discards that mod's uncommitted command batch.
- The authoritative simulation remains the only component allowed to commit world changes at a tick boundary.

A worker process is not a security boundary by itself. Production activation stays disabled until the OS sandbox profile is implemented and tested on every supported deployment target.

## Implementation status

`server/mods/mrs-worker-protocol.ts` implements bounded frame encoding and incremental decoding, UTF-8/JSON parsing, request/response envelope validation and truncated-frame detection. `server/mods/mrs-worker-supervisor.ts` adds one-process-per-mod supervision, serialized requests, request IDs, deadlines, stderr caps, process exit handling and forced termination after faults. The Rust executable implements framed worker mode, module-root path confinement, exact module SHA-256 verification, Wasmtime compilation/ABI validation, persistent guest instantiation, ABI version checking and lifecycle dispatch (initialize/tick/shutdown) with per-dispatch fuel. `MRSWasmtimeRuntime` bridges activation preparation to version-scoped supervised workers, computes the WASM hash separately from the `.mrs` archive hash, retains prior runtime sets for rollback, and exposes tick results to the authoritative server coordinator. However, world/event/storage host imports remain fail-closed stubs. The new `mrs-tick-bridge.ts` accepts a guest-returned JSON `commands` array, validates the complete per-mod batch against the descriptor and owner grant, applies accepted batches atomically through the simulation adapter, and awaits persistence before returning. This bridge is not yet wired into the live server mutation queue. OS sandbox profiles, cgroups, table/resource limits, migration isolation and integrated tests remain mandatory. Production activation stays disabled/fail-closed.
