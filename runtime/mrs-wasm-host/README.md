# MRS Wasm host (Rust)

This crate is the first native component of the MRS runtime toolchain. It currently provides a fail-closed module validator only.

## Validate a package module

Requires Rust 1.97 or newer.

```sh
cargo run --release -- validate /absolute/path/to/module.wasm
```

Before compiling, the validator configures Wasmtime to disable memory64, multi-memory and relaxed SIMD, disables copy-on-write memory initialization so fuel accounting is consistent across hosts, and caps the guest stack at 512 KiB. It then checks:
- module size is within the 32 MiB intake limit;
- imports are functions only, from mrs_host_v1, with exact ABI signatures;
- exactly one exported linear memory has an explicit maximum no larger than 128 MiB;
- extra exported objects are rejected;
- required MRS ABI functions exist with exact signatures;
- unknown exports/imports are rejected.

The command prints a JSON report. A successful report means only that the module's static shape passed this validator. It does not execute the module, verify the publisher signature, or replace the archive loader's hash/signature checks.

## Security boundary

Do not expose this command directly to browser input. The trusted game server must resolve the package directory itself and pass the exact verified entrypoint path. Run the validator in a resource-limited worker process when integrating it with the Node server. Do not mount the package store, secrets, or game save directories into the validator worker.

## Not yet implemented

- Wasmtime instantiation and lifecycle dispatch.
- Host function implementations and capability checks.
- StoreLimits on each live instance, fuel reset per tick, and deterministic command buffering.
- Process supervision, crash recovery, migration worker, and Node IPC.
- Compile, adversarial module, and cross-platform tests.

The crate is intentionally not wired into server startup yet. No untrusted mod is executed by this validator.
