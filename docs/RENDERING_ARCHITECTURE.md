# SIHA Survival — 2D Map + 3D Gameplay

## Product decision

SIHA Survival is one persistent world with two coordinated views:

- **2D world map:** top-down strategic map showing the whole discovered world, with pan/zoom and layers for terrain, players, resources and points of interest.
- **3D gameplay:** primary play mode, first-person exploration and interaction in the same world coordinates.

These are not separate games and must not maintain separate copies of world state.

## Shared world contract

`src/game/world.ts` defines renderer-independent positions, objects and snapshots. X/Z are horizontal world coordinates; Y is elevation. The server owns authoritative multiplayer state. The map and 3D renderer receive snapshots and display them; they do not decide whether a resource was actually collected or a build action is valid.

`worldCellKey` provides a stable cell identifier for map selection, saves and network messages.

## Renderer boundary

`src/render/contracts.ts` defines a replaceable renderer interface. The map renderer and 3D renderer implement the same lifecycle and consume the same world snapshot. The current HTML canvas prototype is not yet a production renderer.

Future implementation can use a WebGL/WebGPU 3D engine while preserving the game-domain and network contracts. Native Android can later supply a native renderer without changing world identity or server protocol.

## Graphics settings

`src/settings/graphics.ts` provides Minimum, Low, Medium, High, Ultra and Custom settings. Render scale, textures, shadows, lighting, view distance, antialiasing, post-processing, FPS target, vegetation density and map detail are represented independently of renderer implementation.

A renderer must gracefully downgrade unsupported features. The selected preset is a request, not a guarantee that every device supports every feature.

## Required consistency

- One world ID, seed, coordinate system and revision sequence.
- Map markers and 3D objects resolve to the same stable object IDs.
- Movement and interactions update shared world state; map view reflects accepted state.
- Client-side prediction is visual only; server acknowledgements/reconciliation remain authoritative.
- Map and 3D camera settings are separate from saved world progress.
