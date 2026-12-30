# MRS security limits

The archive intake pipeline must validate the central directory before extraction and enforce `src/mods/mrs-security-policy.ts` limits. Package paths are normalized to forward slashes; absolute paths, drive prefixes, parent/current-directory segments, invalid platform characters, case-folded duplicate paths, symlinks and hardlinks are rejected. The archive is extracted only into a new private quarantine directory after all metadata limits pass.

The server-side intake implementation is `server/mods/mrs-loader.ts`. It parses the ZIP central directory, accepts only UTF-8 STORE/DEFLATE entries, rejects encrypted, split, ZIP64, linked, special, overlapping or unsafe entries, checks local/central header agreement, bounds decompression, and verifies expanded sizes and CRC-32 before accepting file bytes. It then requires strict UTF-8, rejects duplicate JSON keys and unpaired Unicode surrogates, validates canonical JSON, recomputes the payload SHA-256, checks canonical base64 signature encoding, verifies the publisher Ed25519 signature against a server-configured trusted-key map, writes into a private quarantine directory and atomically renames the verified package into the package store. Storage-directory creation checks every path component and rejects symlinks or non-directory components. The package parser must independently verify actual streamed byte counts while extracting; archive metadata alone is untrusted. It must abort if declared and observed sizes differ, if a file expands beyond its cap, if aggregate expansion exceeds the cap, or if a checksum fails. Never extract over an existing directory or follow links.

The current shared policy in `src/mods/mrs-security-policy.ts` defines these MRS WASM ceilings:

| Limit | Value |
|---|---:|
| Module file | 32 MiB |
| Imports / exports | 64 / 64 |
| Linear memory | 128 MiB |
| Table elements | 100,000 |
| Wasm stack | 512 KiB |
| Fuel per tick | 2,000,000 |
| Output per tick | 2 MiB |
| Persistent namespace per mod | 16 MiB |
| Wall-clock budget per tick | 20 ms |

The Rust validator currently mirrors the module-size, import/export, linear-memory and stack settings. The remaining execution limits must be enforced by the not-yet-integrated runtime host; listing them here does not mean they are already active.

The WASM host must enforce memory, table, stack, fuel, wall-clock, output and namespaced-storage budgets. MRS modules use the mrs-wasm32-v1 ABI: WASI imports are not linked, and only the fixed-signature mrs_host_v1 imports defined in MRS_WASM_ABI.md may be present. Fuel is deterministic and is the primary simulation safety budget; wall-clock limits are a secondary operational guard. Exceeding any budget faults the mod for that tick, records a bounded diagnostic, and applies the configured fault policy (default: suspend the mod and pause world mutation until owner review).

These constants are starting product limits. The loader provides server-side archive intake, signature/hash verification, quarantine storage and install/update state-commit hooks, and the owner-authenticated management API is present. A Rust/Wasmtime validator scaffold now checks module imports and ABI shape but does not execute modules. Adversarial archive/runtime tests, the isolated runtime, tick supervisor and failure policy remain outstanding.
