import test from "node:test";
import assert from "node:assert/strict";
import {
  addPlayer,
  applyPlayerAction,
  createSimulationWorld,
  type SimulationWorld,
} from "../src/game/simulation";

test("world generation is deterministic for the same seed", () => {
  const first = createSimulationWorld("test", 9123, 64, 64);
  const second = createSimulationWorld("test", 9123, 64, 64);
  assert.deepEqual(first.resources, second.resources);
});

test("movement is bounded by the authoritative world", () => {
  const playerId = "player-test";
  const world = addPlayer(createSimulationWorld("test", 1, 16, 16), playerId);
  const player = world.players[playerId];
  const edgeWorld: SimulationWorld = {
    ...world,
    players: {
      ...world.players,
      [playerId]: { ...player, position: { x: 0, y: 0, z: 0 } },
    },
  };
  const moved = applyPlayerAction(edgeWorld, playerId, { type: "move", dx: -1, dz: 0 }, 1);
  assert.equal(moved.result.accepted, false);
  if (!moved.result.accepted) assert.equal(moved.result.code, "OUT_OF_BOUNDS");
});

test("harvesting changes only server-owned resource and inventory", () => {
  const playerId = "player-test";
  let world = addPlayer(createSimulationWorld("test", 9123, 64, 64), playerId);
  const start = world.players[playerId].position;
  const node = Object.values(world.resources)
    .sort((a, b) => Math.abs(a.x - start.x) + Math.abs(a.z - start.z) - Math.abs(b.x - start.x) - Math.abs(b.z - start.z))[0];
  assert.ok(node, "seed must produce at least one resource node");

  let tick = 10;
  while (world.players[playerId].position.x !== node.x) {
    const dx = world.players[playerId].position.x < node.x ? 1 : -1;
    const result = applyPlayerAction(world, playerId, { type: "move", dx, dz: 0 }, tick += 3);
    assert.equal(result.result.accepted, true);
    world = result.world;
  }
  while (world.players[playerId].position.z !== node.z) {
    const dz = world.players[playerId].position.z < node.z ? 1 : -1;
    const result = applyPlayerAction(world, playerId, { type: "move", dx: 0, dz }, tick += 3);
    assert.equal(result.result.accepted, true);
    world = result.world;
  }

  const harvested = applyPlayerAction(world, playerId, { type: "harvest" }, tick + 6);
  assert.equal(harvested.result.accepted, true);
  if (harvested.result.accepted) {
    assert.equal(harvested.result.player.inventory[node.kind], 1);
    assert.equal(harvested.world.resources[node.x + "," + node.z].remaining, node.remaining - 1);
  }
});

test("shelter construction checks inventory and records an authoritative structure", () => {
  const playerId = "player-test";
  const base = addPlayer(createSimulationWorld("test", 5, 32, 32), playerId);
  const player = base.players[playerId];
  const prepared: SimulationWorld = {
    ...base,
    players: {
      ...base.players,
      [playerId]: { ...player, inventory: { wood: 8, stone: 4, berries: 0 } },
    },
  };
  const built = applyPlayerAction(prepared, playerId, { type: "build_shelter" }, 10);
  assert.equal(built.result.accepted, true);
  if (built.result.accepted) {
    assert.equal(built.result.player.inventory.wood, 0);
    assert.equal(built.result.player.inventory.stone, 0);
    assert.equal(built.result.player.shelters, 1);
    assert.equal(Object.keys(built.world.structures).length, 1);
  }
});


test("eating berries consumes food and restores hunger and thirst", () => {
  const playerId = "survivor";
  const base = addPlayer(createSimulationWorld("survival", 3, 32, 32), playerId);
  const player = base.players[playerId];
  const prepared: SimulationWorld = { ...base, players: { ...base.players, [playerId]: { ...player, inventory: { wood: 0, stone: 0, berries: 1 }, hunger: 50, thirst: 60 } } };
  const result = applyPlayerAction(prepared, playerId, { type: "eat_berries" }, 10);
  assert.equal(result.result.accepted, true);
  if (result.result.accepted) {
    assert.equal(result.result.player.inventory.berries, 0);
    assert.equal(result.result.player.hunger, 70);
    assert.equal(result.result.player.thirst, 68);
  }
});

test("survival needs advance only from server ticks and damage at zero needs", () => {
  const playerId = "survivor";
  const base = addPlayer(createSimulationWorld("survival", 3, 32, 32), playerId);
  const player = base.players[playerId];
  const prepared: SimulationWorld = { ...base, players: { ...base.players, [playerId]: { ...player, hunger: 0, thirst: 0, health: 100, lastSurvivalTick: 0 } } };
  const aged = advanceSurvival(prepared, 200);
  assert.equal(aged.players[playerId].health, 98);
  assert.equal(aged.players[playerId].hunger, 0);
  assert.equal(aged.players[playerId].thirst, 0);
});
