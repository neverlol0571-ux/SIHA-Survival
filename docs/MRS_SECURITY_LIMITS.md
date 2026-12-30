# MRS security limits

The archive intake pipeline must validate the central directory before extraction and enforce `src/mods/mrs-security-policy.ts` limits. Package paths are normalized to forward slashes; absolute paths, drive prefixes, parent/current-directory segments, invalid platform characters, case-folded duplicate paths, symlinks and hardlinks are rejected. The archive is extracted only into a new private quarantine directory after all metadata limits pass.

The package parser must independently verify actual streamed byte counts while extracting; archive metadata alone is untrusted. It must abort if declared and observed sizes differ, if a file expands beyond its cap, if aggregate expansion exceeds the cap, or if a checksum fails. Never extract over an existing directory or follow links.

The WASM host must enforce memory, table, stack, fuel, wall-clock, output and namespaced-storage budgets. Fuel is deterministic and is the primary simulation safety budget; wall-clock limits are a secondary operational guard. Exceeding any budget faults the mod for that tick, records a bounded diagnostic, and applies the configured fault policy (default: suspend the mod and pause world mutation until owner review).

These constants are starting product limits, not a claim that a production sandbox already exists. The archive parser, signature verification, isolated runtime and fault supervisor still need implementation and adversarial testing.
