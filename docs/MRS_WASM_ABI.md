# MRS WASM ABI v1

This document defines the guest/host boundary for the mrs-wasm32-v1 runtime identifier. The ABI is language-neutral: a mod may be compiled from Rust, C/C++, or another language that can emit a compatible WebAssembly module. Language runtimes and standard libraries are not implicitly available.

## Security model

- The module is validated and executed by an embedded Wasmtime host written in Rust.
- The host does not link WASI. Modules receive no filesystem, process, environment, clock, random, or socket imports.
- The only permitted imports are the explicitly versioned functions in the mrs_host_v1 namespace below.
- The module receives no raw database client, server secret, path, file handle, socket, or process handle.
- Every host call checks the calling mod's owner-granted capability and per-tick budgets.
- All game mutations are submitted as bounded commands and applied by the authoritative simulation at a tick boundary. A mod cannot mutate the in-memory world directly.
- Fuel is the deterministic CPU budget. Wall-clock interruption is a secondary operational safeguard. Memory and table limits are enforced by the runtime resource limiter.

## Required exports

The module must export one linear memory named memory and these functions:

| Export | Signature | Meaning |
|---|---|---|
| mrs_abi_version | () -> i32 | Must return 1. |
| mrs_alloc | (i32) -> i32 | Allocate guest memory for host input; returns pointer or a negative error. |
| mrs_free | (i32, i32) -> () | Release a guest allocation. |
| mrs_dispatch | (i32, i32, i32) -> i64 | Dispatch one lifecycle operation; arguments are operation, input pointer, input length. |

mrs_dispatch returns a packed 64-bit value: high 32 bits are the output pointer, low 32 bits are the output byte length. Zero length means an empty response. The host checks pointer arithmetic, memory bounds, output length and UTF-8/JSON validity before accepting the response. The guest must keep the returned buffer valid until the host copies it, then the host calls mrs_free.

Operation IDs:
- 1 — initialize; input is the server-approved mod context.
- 2 — simulation tick; input is a deterministic tick context and read-only event batch.
- 3 — shutdown; input contains the shutdown reason.
- 4 — world migration; input is a bounded migration request. This operation is available only in the dedicated migration worker, never in the live tick worker.

All input/output payloads are UTF-8 JSON with a maximum encoded size of 2 MiB per tick. The host rejects duplicate JSON keys, invalid UTF-8, unknown top-level fields, non-finite numbers and oversized arrays/strings.

## Permitted host imports

The only import module is mrs_host_v1. Imports have fixed signatures:

| Import | Signature | Capability |
|---|---|---|
| log | (i32 level, i32 ptr, i32 len) -> i32 | none; bounded diagnostic output |
| world_read | (i32 queryPtr, i32 queryLen, i32 outPtr, i32 outCap) -> i32 | world.read |
| world_command | (i32 ptr, i32 len) -> i32 | Specific mutation capability checked per command |
| event_publish | (i32 ptr, i32 len) -> i32 | events.publish |
| storage_get | (i32 keyPtr, i32 keyLen, i32 outPtr, i32 outCap) -> i32 | storage.namespace |
| storage_set | (i32 keyPtr, i32 keyLen, i32 valuePtr, i32 valueLen) -> i32 | storage.namespace |

Host import return conventions:
- `world_read` and `storage_get` return the number of bytes written to the caller-provided output buffer; `0` means an empty result.
- `world_command`, `event_publish` and `storage_set` return `0` when the request is accepted into the current tick transaction.
- Negative values are stable error codes: `-1` invalid input/bounds, `-2` capability denied, `-3` budget exceeded, `-4` output capacity too small, `-5` key or object not found, `-6` operation unavailable in the current lifecycle.
These queued operations do not imply that the simulation has committed the mutation.
- `log` returns `0` when the bounded diagnostic was accepted.

Unknown import modules, import names, kinds or function signatures reject the module before instantiation. The current validator also rejects duplicate import names, caps import/export counts at 64, requires exactly one exported memory, and rejects additional exported objects. WASI imports are not permitted. No host import exposes networking, arbitrary file access, environment variables, system time, random numbers or process control.

## Determinism rules

- Tick context contains the authoritative tick number and a deterministic seed derived by the host for that mod/tick.
- The guest must not read wall-clock time or system randomness.
- Commands are sorted by deterministic mod load order and command sequence before validation/application.
- Host calls cannot directly apply mutations; they append bounded commands to the current tick transaction.
- A mod that traps, exhausts fuel, exceeds memory/output/storage budgets, or emits invalid commands is suspended according to the server's fault policy. No partial command batch from a failed tick is committed.

## Versioning

mrs-wasm32-v1 is an immutable ABI identifier. A future incompatible ABI must use a new runtime identifier and explicit manifest compatibility; it must not silently reinterpret v1 packages.

## Implementation status

The Rust worker now performs Wasmtime compilation, ABI validation, module-hash verification, bounded IPC, guest instantiation, ABI version checking, persistent per-worker Store/Instance ownership, and lifecycle dispatch for operation IDs 1–3. Each dispatch receives a fresh 2,000,000-unit Wasmtime fuel budget. Guest traps or failed dispatches return a bounded error and terminate that worker process so its Store cannot be reused.

Important limitations remain: host imports are currently safe stubs (log is accepted but not emitted; world, event and storage calls return lifecycle-unavailable code -6). Guest code can execute deterministic computation and return JSON, but it cannot yet read the world, persist mod storage, publish events or submit world mutations. Guest output is not yet connected to the authoritative simulation transaction. The TypeScript activation coordinator still requires a runtime adapter and does not launch these workers in live sessions. OS-level sandboxing, table/resource limiter verification, migration-worker separation and adversarial end-to-end tests are still required.
