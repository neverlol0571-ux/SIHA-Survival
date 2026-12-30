# SIHA Survival — server configuration and MRS mod platform

## Server creation and ownership

A server is an independently configured world instance owned by an authenticated account. Creation must use a trusted HTTPS endpoint, verify the caller's account and owner-creation credential on the server, validate the complete configuration, and create the lobby atomically. The 24-character MineReal_Studio owner credential is a one-time bootstrap secret: generated only when the secure endpoint and verifier storage are ready, displayed once, hashed server-side with a modern password-hashing algorithm, never embedded in the client, never logged, and never returned by later reads. It is not the same thing as an optional player join password.

## World dimensions

The map is a square grid of sectors with independently selected X/Z dimensions from 3×3 through 12×12. A sector is a stable streaming and persistence unit. The world seed and generation version are immutable after world creation unless a mod or owner-triggered map wipe explicitly replaces the world. The engine must stream sectors rather than instantiate the entire 12×12 world at once. Each sector has stable IDs so players, structures, resources, monuments and modded POIs survive save/load.

## Configuration groups

The canonical typed contract is `src/game/server-config.ts`. Settings include:

- Identity and discovery: server name, description, public/unlisted/private visibility, capacity.
- World: sector dimensions, seed, procedural generation, biome/resource density, monuments.
- Economy: separate 1–100× values for gathered resources, components, scrap, recycler output, crafting/building costs and respawn cadence.
- Survival: hunger, thirst, temperature, day/night length, damage and regeneration.
- Combat: PvP modes, safe-zone policy, NPCs, animals, fall damage, friendly fire, raid damage.
- Building: decay, upkeep, stability, repair costs, privilege radius.
- Teams: team capacity, team markers and friendly-fire policy.
- Progression: death inventory, blueprints, research and experience.
- Operations: wipe policy and 1–120 day interval, UTC wipe hour, restart schedule, backup cadence and save interval.
- Access: optional player password, new-player admission, spectators and whitelist.
- Mods: enable/disable, allowlist, client package requirement and permission to override world/rules.

All numeric settings have server-side bounds. A client UI may preview settings but the authoritative host validates them again. A configuration update is versioned, audited and applied at a safe simulation boundary. Settings that would invalidate existing world data require an explicit owner confirmation and may require a wipe.

## Wipe semantics

The wipe interval is 1–120 days. Wipe mode is independently selected: map and player progress, map only, player progress only, or never. Wipes use a persisted UTC schedule, announce in advance, create a pre-wipe backup, acquire a per-server lock, and record a unique wipe generation ID so restarts cannot execute the same wipe twice. Mod-owned persistent data declares whether it resets with map or player wipes.

## MRS mod package

`.MRS` is the MineReal_Studio mod package format. It is a versioned archive containing:
- `manifest.json`: package ID, semantic version, author, game API compatibility, entrypoint, requested permissions and declared contributions.
- `scripts/`: sandboxed WebAssembly modules or the approved SIHA mod instruction format; no arbitrary native executable or unrestricted host filesystem/network access.
- `maps/`: custom map definitions, terrain/biome data and sector metadata.
- `poi/`: monuments, named locations, loot-zone definitions and spawn metadata.
- `rules/`: declared economy, survival, combat, crafting, building, progression and server rule overrides.
- `assets/`: models, textures, audio, localization and UI resources.
- `client/manifest.json` (optional): client-side presentation package and required client mod version.

The server validates archive size, path traversal, file hashes, manifest schema, game API compatibility, signatures, dependencies and permissions before activation. Mods run in a deterministic, resource-limited sandbox. No mod can access server secrets, owner passwords, Supabase service keys, arbitrary files or unrestricted network sockets.

## Full-server mod authority

A server mod can transform the whole server, not merely add items. With owner approval and explicit manifest permissions it can:
- replace world generation and provide custom maps/sectors;
- add, remove or replace monuments and other points of interest;
- override economy multipliers and all reward/cost tables;
- add mechanics, entities, items, crafting/research recipes and events;
- change survival, combat, building, raid, progression and wipe rules;
- define server-specific modes, spawn logic and win/lose conditions;
- provide matching client assets and UI extensions.

The server remains authoritative. A mod's rule overrides become the effective configuration layer; owner settings are the base layer, mod overrides are applied in declared priority order, and the final resolved configuration is sent to clients as read-only metadata. Conflicting mods are rejected unless the owner explicitly resolves the conflict. A mod cannot bypass authentication, access control, anti-cheat validation, persistence integrity or platform safety limits.

## Mod lifecycle and multiplayer compatibility

Install, update, enable, disable and remove operations are owner-only. Each change creates a server revision and requires a restart or controlled world migration. The host checks whether connected clients have required client packages and exact compatible versions before allowing them to join. Server-only mods need no client package. Modded servers are clearly marked **MODDED**; unmodified servers are **VANILLA**. Saves record the active mod IDs, versions, content hashes, API version and resolved ruleset hash. A save cannot be loaded with a different incompatible mod set.

## Branding

The main menu and server browser display: **SIHA Survival — проект принадлежит MineReal_Studio**. The brand is a studio attribution, not a claim that the project is an official Rust product. SIHA's implementation, maps, assets and mod APIs remain original.

## Implementation boundary

The typed configuration and manifest validators are foundational contracts, not a completed server browser, archive loader, sandbox runtime, custom-map renderer or full wipe scheduler. Those systems are implemented in later stages. No server mod is executed merely because a client uploaded an archive.


The six-stage implementation status is tracked in [`MRS_DEVELOPMENT_STAGES.md`](./MRS_DEVELOPMENT_STAGES.md). The detailed activation/backup transaction contract is in [`MRS_ACTIVATION_TRANSACTION.md`](./MRS_ACTIVATION_TRANSACTION.md).


## Runtime wiring status (foundation milestone)

Newly created lobby worlds now pass through `configFromLegacyLobby` and `createConfiguredSimulationWorld`, which validate the canonical configuration before constructing the simulation. The initial default is a 3×3 sector world (128 simulation cells per sector, 384×384 cells total). The existing lobby `resource_multiplier` is carried into the simulation as the resource gather multiplier, preserving compatibility with lobbies created before the full configuration schema.

The configuration module also exposes bounded, tested rule helpers for gather/recycler output, PvP eligibility and player-capacity checks. These are policy primitives, not yet a complete server-owner control panel: full configuration persistence/API, runtime enforcement of every setting, recycler/component gameplay, sector streaming and scheduled wipe/restart workers remain outstanding. Existing saved worlds are loaded unchanged; this change does not resize or wipe them.


## Owner-managed configuration persistence

The hosted Supabase schema now stores `game_lobbies.server_config` as JSONB. Lobby creation writes the complete validated configuration. Owners can read/update it through `siha_get_lobby_config` and `siha_update_lobby_config`; both functions require an authenticated owner, and direct anonymous execution is revoked. The update RPC validates the map sector bounds (3–12), resource multiplier (1–100), PvP enum, and player capacity (2–32), then synchronizes the legacy lobby columns used by discovery and membership.

The trusted game server reads this persisted configuration when a world session is first created. It uses configured map dimensions and seed, exposes the server settings in the authoritative snapshot, and rejects new unique player connections when the configured online capacity is reached. Existing world snapshots are deliberately not resized when settings change; map-size/seed changes require a future explicit map-reset workflow.

The lobby creation form currently exposes map X/Z sectors, gather multiplier, player capacity and PvP selection. The complete configuration schema exists, but settings editing after creation and runtime application of every rule (including safe-zone geometry, NPCs, decay, schedules, wipes and recycler/component multipliers) are still pending. The “safe-zones” PvP value is currently a stored policy selection only; safe-zone spatial enforcement is not implemented yet.


The owner configuration RPCs use PostgreSQL invoker security and rely on the existing authenticated owner UPDATE policy plus lobby-member SELECT policy. Database verification confirms both functions are not executable by `anon`, are executable by `authenticated`, and are not SECURITY DEFINER. Remaining advisor warnings concern older membership/owner helper RPCs and the intentionally policy-less server-only snapshot/MRS tables; they are not introduced by the server configuration RPCs.


## Runtime survival and world clock

The trusted server now applies the lobby's `survival.hungerEnabled`, `survival.thirstEnabled`, and `survival.regenerationMultiplier` values during both action-driven and periodic world ticks. Disabled needs are held at 100 and cannot trigger starvation; enabled needs continue using server-owned elapsed ticks. Regeneration is applied only while the player is not starving, is capped at 100 health, and scales with the configured multiplier. Starvation damage still starts only after an enabled need reaches zero; the regression tests cover an already-empty meter as well as the exact depletion boundary.

The server snapshot now includes `world_time`, derived from the authoritative 100 ms server tick and the configured day/night lengths. It reports day number, day/night phase, phase progress and cycle progress. This is a server-side clock contract; a client visual transition or lighting renderer is not implemented yet. Temperature simulation and configurable environmental damage are also not wired to gameplay at this milestone.


## Resource regeneration, components and recycler

Resource nodes now become depleted after their final unit is gathered and receive a server-tick respawn deadline. At the default 1× gather-respawn setting the delay is one game hour (36,000 authoritative 100 ms ticks); higher values shorten the delay proportionally, down to 36 seconds at 100×. The periodic server loop and action path both process due respawns. The depleted-node deadline is persisted in the compact world snapshot and restored after a server restart.

The economy settings are now wired into gathering separately: ordinary resources use `resourceMultiplier`, scrap uses `scrapMultiplier`, component drops use `componentMultiplier`, and recycling outputs use `recyclerMultiplier`. Harvesting scrap deterministically grants one of five component types (gears, metal pipes, sewing kits, rope, or tech trash), multiplied by the configured component rate.

A player can build a recycler for 20 wood and 15 metal fragments. It is owner-operated and converts components into scrap, metal fragments, or fiber according to server-defined recipes; the configured recycler multiplier scales output. The client exposes component counts, recycler construction, and one-item recycle controls for all five component types. Component items are also supported by inventory normalization, dropped bags, and owner chest transfers.

The current recycler is a functional first pass: there is no recycler animation, timed processing queue, fuel requirement, durability, or owner settings UI yet. The broader loot-table and POI/container loot systems remain future work.
