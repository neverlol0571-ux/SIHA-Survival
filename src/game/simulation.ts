import type { WorldPoint } from "./world";

export type ResourceKind = "wood" | "stone" | "berries";
export type PlayerInventory = Record<ResourceKind, number>;
export type PlayerState = {
  playerId: string;
  position: WorldPoint;
  inventory: PlayerInventory;
  shelters: number;
  health: number;
  hunger: number;
  thirst: number;
  lastActionTick: number;
  lastSurvivalTick: number;
  hungerTickRemainder: number;
  thirstTickRemainder: number;
  healthTickRemainder: number;
};
export type ResourceNode = {
  id: string;
  kind: ResourceKind;
  x: number;
  z: number;
  remaining: number;
};
export type Structure = { id: string; kind: "shelter"; x: number; z: number; ownerId: string };
export type SimulationWorld = {
  worldId: string;
  seed: number;
  width: number;
  depth: number;
  tick: number;
  revision: number;
  resourceMultiplier: number;
  players: Record<string, PlayerState>;
  resources: Record<string, ResourceNode>;
  structures: Record<string, Structure>;
};
export type PlayerAction =
  | { type: "move"; dx: -1 | 0 | 1; dz: -1 | 0 | 1 }
  | { type: "harvest" }
  | { type: "eat_berries" }
  | { type: "build_shelter" };
export type ActionResult =
  | { accepted: true; revision: number; player: PlayerState; event: string }
  | { accepted: false; code: "PLAYER_NOT_FOUND" | "INVALID_ACTION" | "OUT_OF_BOUNDS" | "COOLDOWN" | "NO_RESOURCE" | "INSUFFICIENT_RESOURCES" | "OCCUPIED"; revision: number };

/** Advance survival needs from trusted server time; clients never submit vitals. */
export function advanceSurvival(world: SimulationWorld, serverTick: number): SimulationWorld {
  if (!Number.isSafeInteger(serverTick) || serverTick <= world.tick) return world;
  let changed = false;
  const players = { ...world.players };
  for (const [id, player] of Object.entries(world.players)) {
    const elapsed = Math.max(0, serverTick - (player.lastSurvivalTick ?? world.tick));
    if (elapsed < 1) continue;
    const hungerTicks = (player.hungerTickRemainder ?? 0) + elapsed;
    const thirstTicks = (player.thirstTickRemainder ?? 0) + elapsed;
    const healthTicks = (player.healthTickRemainder ?? 0) + elapsed;
    const hungerLoss = Math.floor(hungerTicks / 600);
    const thirstLoss = Math.floor(thirstTicks / 400);
    const hunger = Math.max(0, player.hunger - hungerLoss);
    const thirst = Math.max(0, player.thirst - thirstLoss);
    const healthLoss = Math.floor(healthTicks / 100);
    const health = Math.max(0, player.health - ((hunger === 0 || thirst === 0) ? healthLoss : 0));
    players[id] = {
      ...player, hunger, thirst, health, lastSurvivalTick: serverTick,
      hungerTickRemainder: hungerTicks % 600,
      thirstTickRemainder: thirstTicks % 400,
      healthTickRemainder: healthTicks % 100,
    };
    changed = true;
  }
  return changed ? { ...world, tick: serverTick, revision: world.revision + 1, players } : { ...world, tick: serverTick };
}

const key = (x: number, z: number) => x + "," + z;
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
function random01(seed: number, x: number, z: number): number {
  const value = Math.sin(seed * 12.9898 + x * 78.233 + z * 37.719) * 43758.5453;
  return value - Math.floor(value);
}

export function normalizeResourceMultiplier(value: unknown): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? Math.max(1, Math.min(100, parsed)) : 1;
}

export function createSimulationWorld(worldId: string, seed: number, width = 128, depth = 128, resourceMultiplier = 1): SimulationWorld {
  const w = clamp(Math.floor(width), 16, 2048);
  const d = clamp(Math.floor(depth), 16, 2048);
  const resources: Record<string, ResourceNode> = {};
  for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) {
    if (Math.abs(x - Math.floor(w / 2)) < 3 && Math.abs(z - Math.floor(d / 2)) < 3) continue;
    const roll = random01(seed, x, z);
    const kind: ResourceKind | null = roll > .965 ? "wood" : roll > .94 ? "stone" : roll > .91 ? "berries" : null;
    if (kind) resources[key(x, z)] = { id: "res-" + key(x, z), kind, x, z, remaining: kind === "wood" ? 3 : kind === "stone" ? 2 : 2 };
  }
  return { worldId, seed, width: w, depth: d, tick: 0, revision: 0, resourceMultiplier: normalizeResourceMultiplier(resourceMultiplier), players: {}, resources, structures: {} };
}

export function addPlayer(world: SimulationWorld, playerId: string): SimulationWorld {
  if (!playerId || playerId.length > 128) throw new Error("Invalid player id.");
  if (world.players[playerId]) return world;
  const players = { ...world.players, [playerId]: {
    playerId, position: { x: Math.floor(world.width / 2), y: 0, z: Math.floor(world.depth / 2) },
    inventory: { wood: 0, stone: 0, berries: 0 }, shelters: 0, health: 100, hunger: 100, thirst: 100, lastActionTick: -100, lastSurvivalTick: world.tick, hungerTickRemainder: 0, thirstTickRemainder: 0, healthTickRemainder: 0
  }};
  return { ...world, players, revision: world.revision + 1 };
}

/** Server-authoritative action resolver. Never accept inventory or final coordinates from clients. */
export function applyPlayerAction(world: SimulationWorld, playerId: string, action: PlayerAction, serverTick: number): { world: SimulationWorld; result: ActionResult } {
  const player = world.players[playerId];
  if (!player) return { world, result: { accepted: false, code: "PLAYER_NOT_FOUND", revision: world.revision } };
  if (!action || typeof action !== "object" || !["move", "harvest", "eat_berries", "build_shelter"].includes(action.type)) {
    return { world, result: { accepted: false, code: "INVALID_ACTION", revision: world.revision } };
  }
  const cooldown = action.type === "move" ? 2 : 5;
  if (!Number.isInteger(serverTick) || serverTick - player.lastActionTick < cooldown) {
    return { world, result: { accepted: false, code: "COOLDOWN", revision: world.revision } };
  }

  let nextPlayer: PlayerState = { ...player, position: { ...player.position }, inventory: { ...player.inventory }, lastActionTick: serverTick };
  let nextResources = world.resources;
  let nextStructures = world.structures;
  let event = "";

  if (action.type === "move") {
    if (![-1, 0, 1].includes(action.dx) || ![-1, 0, 1].includes(action.dz) || (action.dx === 0 && action.dz === 0) || (action.dx !== 0 && action.dz !== 0)) {
      return { world, result: { accepted: false, code: "INVALID_ACTION", revision: world.revision } };
    }
    const x = player.position.x + action.dx;
    const z = player.position.z + action.dz;
    if (x < 0 || z < 0 || x >= world.width || z >= world.depth) return { world, result: { accepted: false, code: "OUT_OF_BOUNDS", revision: world.revision } };
    nextPlayer.position = { ...player.position, x, z };
    event = "player.moved";
  } else if (action.type === "harvest") {
    const cell = key(player.position.x, player.position.z);
    const node = world.resources[cell];
    if (!node || node.remaining <= 0) return { world, result: { accepted: false, code: "NO_RESOURCE", revision: world.revision } };
    nextResources = { ...world.resources, [cell]: { ...node, remaining: node.remaining - 1 } };
    nextPlayer.inventory[node.kind] += world.resourceMultiplier;
    event = "resource.harvested";
  } else if (action.type === "eat_berries") {
    if (player.inventory.berries < 1) return { world, result: { accepted: false, code: "INSUFFICIENT_RESOURCES", revision: world.revision } };
    nextPlayer.inventory.berries -= 1;
    nextPlayer.hunger = Math.min(100, player.hunger + 20);
    nextPlayer.thirst = Math.min(100, player.thirst + 8);
    event = "player.ate";
  } else {
    const cell = key(player.position.x, player.position.z);
    if (world.structures[cell]) return { world, result: { accepted: false, code: "OCCUPIED", revision: world.revision } };
    if (player.inventory.wood < 8 || player.inventory.stone < 4) return { world, result: { accepted: false, code: "INSUFFICIENT_RESOURCES", revision: world.revision } };
    nextPlayer.inventory.wood -= 8;
    nextPlayer.inventory.stone -= 4;
    nextPlayer.shelters += 1;
    nextStructures = { ...world.structures, [cell]: { id: "shelter-" + cell, kind: "shelter", x: player.position.x, z: player.position.z, ownerId: playerId } };
    event = "structure.built";
  }

  const nextWorld: SimulationWorld = {
    ...world, tick: Math.max(world.tick, serverTick), revision: world.revision + 1,
    players: { ...world.players, [playerId]: nextPlayer }, resources: nextResources, structures: nextStructures
  };
  return { world: nextWorld, result: { accepted: true, revision: nextWorld.revision, player: nextPlayer, event } };
}
