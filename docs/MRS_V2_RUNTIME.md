# MRS v2 — package, API and runtime foundation

## Goal

MRS (MineReal_Studio) is SIHA Survival's native mod package format. A mod may be content-only, mechanics-only, or a full conversion that replaces world generation, maps, points of interest (POIs/monuments), economy, survival rules, combat, building, progression, events and presentation. A full conversion is still hosted by the SIHA server process and must use the supported API; it is not an arbitrary executable or a second uncontrolled server.

## Package layout and container profile

A distributable `.MRS` package (extension is case-insensitive) is a ZIP container using UTF-8 entry names and only STORE or DEFLATE compression. Encryption, ZIP symlinks/hardlinks, absolute paths, parent traversal, duplicate normalized paths and ZIP64 are forbidden. The 128 MiB compressed archive limit makes ZIP64 unnecessary. `manifest.json` must be a regular file at the archive root; extraction must occur into a fresh quarantine directory only after the central directory has passed structural and resource-limit checks.

The root `manifest.json` must itself be RFC 8785 canonical JSON (no BOM or insignificant whitespace); this also rejects duplicate-key ambiguity. The `contentHash` is SHA-256 over all regular package payload files except `manifest.json`, sorted by normalized UTF-8 path. The digest stream is unambiguous: for each file append a 4-byte big-endian path-byte length, the UTF-8 path bytes, an 8-byte big-endian content length, then the exact uncompressed file bytes. The Ed25519 signature signs the UTF-8 bytes `MRS2\n` followed by RFC 8785 canonical JSON for the manifest with `signature.value` replaced by the empty string. This binds the manifest metadata and payload digest without a circular hash. The trusted host must independently recompute both digest and signature; a manifest-provided hash is never trusted.

A distributable package contains:

```text
manifest.json
server/module.wasm
maps/                 # optional custom world/sector definitions
poi/                  # optional POIs, monuments, loot/spawn metadata
rules/                # optional declarative rule and economy overrides
content/              # items, recipes, entities, events
assets/               # original models, textures, audio, localization
client/               # optional client presentation package
migrations/           # versioned, bounded world-data migrations
```

The archive is data plus WebAssembly modules. Do not execute shell scripts, native libraries, arbitrary binaries, or JavaScript with ambient Node/browser privileges.

## Manifest v2

The JSON Schema is the normative structural contract at `schemas/mrs-manifest-v2.schema.json`; `validateMRSDescriptor` adds equivalent runtime checks before the archive is trusted. The schema does not replace cryptographic verification or archive parsing.

The canonical TypeScript descriptor is `src/mods/mrs-runtime-contract.ts`; the machine-readable JSON Schema is `schemas/mrs-manifest-v2.schema.json`. Both define the same v2 manifest contract. The validator also rejects unsafe entrypoint/client paths, malformed semantic versions, duplicate dependency/order declarations and malformed signature encodings. It includes:
- stable reverse-DNS-like package ID and semantic version;
- exact MRS format/API/runtime compatibility;
- archive content hash and Ed25519 signature metadata;
- requested capabilities (least privilege);
- required/optional dependencies, conflicts, deterministic load ordering;
- server/client package requirements;
- custom-world/map/POI declarations and migration identifier;
- declared rule overrides with priority and explicit owner approval.

A package is untrusted until archive limits, path safety, manifest schema, hashes, publisher signature, API compatibility, dependency graph and owner grants have all passed.

## Capability model

Capabilities are granular. Examples include world generation/replacement, POI registration/replacement, individual rules domains, item/recipe/entity registration, events, namespaced storage, UI extensions and asset registration. The owner grants capabilities per mod. A mod cannot grant capabilities to itself or another mod.

The security boundary is the host API: every call checks the active mod identity, granted capability, resource budget and current lifecycle state. The WebAssembly runtime has no ambient filesystem, process, secret, Supabase key, arbitrary socket or host shell access. MRS v2 uses the restricted mrs-wasm32-v1 ABI described in MRS_WASM_ABI.md. It does not link WASI; only fixed-signature functions from mrs_host_v1 may be imported. The embedded host is planned in Rust with Wasmtime, not Node's built-in WASI. Network access, if ever introduced, must be a separate explicit capability with domain allowlisting and server-side policy.

## Full-conversion model

A full-conversion mod can provide:
1. a custom map or generator and sector streaming definitions;
2. replacement/additional POIs, monuments and spawn tables;
3. custom items, entities, recipes, loot and progression;
4. economy and all server multipliers;
5. survival, combat, building, raid and win-condition mechanics;
6. custom events, schedules, spawn rules and UI/client assets.

The host applies layers in this order: engine invariants -> game defaults -> server-owner configuration -> enabled mod overrides in deterministic dependency/load order -> validated runtime state. A mod may not override authentication, ownership, anti-cheat invariants, save integrity, sandbox limits or secret handling. If two mods write the same exclusive key without an explicit compatible merge strategy, activation fails rather than silently choosing one.

## Deterministic activation

`resolveMRSModSet` checks duplicate IDs, required dependencies, supported version ranges, declared conflicts, owner grants, client package declarations and dependency/load-order cycles. The production host must additionally:
- verify Ed25519 signatures against trusted publisher keys or an owner-approved unsigned-mod policy;
- compute the real SHA-256 archive and resolved-ruleset fingerprints;
- verify exact client package hashes before allowing players to join;
- execute WASM with fuel, memory, stack, wall-clock and output limits;
- serialize all world mutations at simulation tick boundaries;
- persist mod IDs, versions, archive hashes, API version and world schema version with every save.

## Installation lifecycle

Install, enable, disable, update and remove are owner-only operations. Upload first lands in quarantine. Validation happens before extraction; extraction rejects absolute paths, parent traversal, symlinks, duplicate normalized paths, oversized files and decompression bombs. Activation creates a rollback point. World-changing mods require a declared migration or a fresh world. Failed activation restores the prior mod set and world snapshot.

A modded server is visibly labelled `MODDED`; a server with no enabled MRS packages is `VANILLA`. The client receives only a signed/read-only resolved mod catalogue and required client package hashes. It never receives owner credentials or server secrets.

## Compatibility and saves

A save is bound to the exact enabled mod set and world schema. If a required mod is missing, changed, or incompatible, the host refuses normal loading and offers an owner recovery path (restore backup, install exact package, or run a validated migration). It must never silently load a world with missing content.

## Current implementation boundary

The descriptor validator, formal JSON Schema, dependency/load-order resolver, override-resolution contracts, ZIP archive parser, strict UTF-8 and duplicate-key-safe canonical manifest parsing, SHA-256/Ed25519 verification, quarantine installer, durable owner state and owner-authenticated management API are present in code. The Rust Wasmtime crate at runtime/mrs-wasm-host currently validates module structure and ABI signatures only; it does not instantiate or execute mods. The actual sandbox execution host, migration worker, custom map/POI runtime, client package delivery, mod browser and in-game mod installer remain incomplete. Do not claim mods can run until those components are integrated and verified.


The language-neutral ABI and restricted import policy are specified in [`MRS_WASM_ABI.md`](./MRS_WASM_ABI.md). The Rust validator's build and usage notes are in [`../runtime/mrs-wasm-host/README.md`](../runtime/mrs-wasm-host/README.md).
