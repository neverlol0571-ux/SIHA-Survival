import test from "node:test";
import assert from "node:assert/strict";
import {
  addPlayer,
  COMPONENT_ITEMS,
  applyPlayerAction,
  createSimulationWorld,
  advanceSurvival,
  normalizePlayerInventory,
  emptyInventory,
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
      [playerId]: { ...player, inventory: { ...emptyInventory(), wood: 8, stone: 4, berries: 0 } },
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
  const prepared: SimulationWorld = { ...base, players: { ...base.players, [playerId]: { ...player, inventory: { ...emptyInventory(), wood: 0, stone: 0, berries: 1 }, hunger: 50, thirst: 60 } } };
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


test("death drops inventory into a recoverable bag and blocks actions until respawn", () => {
  const id="survivor";
  const base=addPlayer(createSimulationWorld("death",44,32,32),id);
  const p=base.players[id];
  const loaded:SimulationWorld={...base,players:{...base.players,[id]:{...p,inventory:{...emptyInventory(),wood:12,stone:6,berries:3},hunger:0,thirst:0,health:1,lastSurvivalTick:0}}};
  const dead=advanceSurvival(loaded,100);
  assert.equal(dead.players[id].alive,false);
  assert.equal(dead.players[id].inventory.wood,0);
  assert.equal(Object.values(dead.droppedBags).length,1);
  const blocked=applyPlayerAction(dead,id,{type:"move",dx:1,dz:0},101);
  assert.equal(blocked.result.accepted,false);
  if(!blocked.result.accepted)assert.equal(blocked.result.code,"PLAYER_DEAD");
  const early=applyPlayerAction(dead,id,{type:"respawn"},101);
  assert.equal(early.result.accepted,false);
  const revived=applyPlayerAction(dead,id,{type:"respawn"},151);
  assert.equal(revived.result.accepted,true);
  if(revived.result.accepted){assert.equal(revived.result.player.alive,true);assert.equal(revived.result.player.health,100);assert.equal(revived.result.player.deaths,1);}
});

test("loot bag transfers all items atomically and removes the bag", () => {
  const id="looter";
  let world=addPlayer(createSimulationWorld("loot",45,32,32),id);
  const p=world.players[id];
  const bag={id:"bag-test",x:p.position.x,z:p.position.z,ownerId:"other",inventory:{...emptyInventory(),wood:7,stone:2,berries:4},createdTick:1};
  world={...world,droppedBags:{[bag.id]:bag}};
  const result=applyPlayerAction(world,id,{type:"loot_bag"},10);
  assert.equal(result.result.accepted,true);
  assert.equal(Object.keys(result.world.droppedBags).length,0);
  if(result.result.accepted){assert.equal(result.result.player.inventory.wood,7);assert.equal(result.result.player.inventory.stone,2);assert.equal(result.result.player.inventory.berries,4);}
});

test("campfire crafting consumes resources and creates a world structure", () => {
  const id="builder";
  let world=addPlayer(createSimulationWorld("craft",46,32,32),id);
  const p=world.players[id];
  world={...world,players:{...world.players,[id]:{...p,inventory:{...emptyInventory(),wood:5,stone:2,berries:0}}}};
  const result=applyPlayerAction(world,id,{type:"build_campfire"},10);
  assert.equal(result.result.accepted,true);
  assert.equal(Object.values(result.world.structures)[0]?.kind,"campfire");
  if(result.result.accepted){assert.equal(result.result.player.inventory.wood,0);assert.equal(result.result.player.inventory.stone,0);}
});


test("legacy inventory snapshots gain new item slots without losing old resources", () => {
  assert.deepEqual(normalizePlayerInventory({wood:8,stone:2,berries:1}), {
    wood:8,stone:2,berries:1,fiber:0,metal_fragments:0,scrap:0,gears:0,metal_pipes:0,sewing_kits:0,rope:0,tech_trash:0,bandages:0,water_bottle:0,
  });
});

test("crafting creates durable tools and tools improve the matching harvest", () => {
  const id="tool-user";
  let world=addPlayer(createSimulationWorld("tools",712,64,64),id);
  const p=world.players[id];
  world={...world,players:{...world.players,[id]:{...p,inventory:{...p.inventory,wood:5,stone:3,fiber:2}}}};
  const crafted=applyPlayerAction(world,id,{type:"craft_stone_axe"},10);
  assert.equal(crafted.result.accepted,true);
  if(!crafted.result.accepted)return;
  assert.equal(crafted.result.player.equipment.stoneAxeDurability,50);
  const tree=Object.values(crafted.world.resources).find(n=>n.kind==="wood");
  assert.ok(tree);
  const positioned={...crafted.world,players:{...crafted.world.players,[id]:{...crafted.result.player,position:{x:tree!.x,y:0,z:tree!.z},lastActionTick:10}}};
  const harvested=applyPlayerAction(positioned,id,{type:"harvest"},20);
  assert.equal(harvested.result.accepted,true);
  if(harvested.result.accepted){assert.equal(harvested.result.player.inventory.wood,3);assert.equal(harvested.result.player.equipment.stoneAxeDurability,49);assert.equal(harvested.result.player.experience,20);}
});

test("bandage recipe consumes ingredients and heals only when health is missing", () => {
  const id="medic";
  let world=addPlayer(createSimulationWorld("medic",713,32,32),id);
  const p=world.players[id];
  world={...world,players:{...world.players,[id]:{...p,inventory:{...p.inventory,fiber:3,berries:2},health:60}}};
  const crafted=applyPlayerAction(world,id,{type:"craft_bandage"},10);
  assert.equal(crafted.result.accepted,true);
  if(!crafted.result.accepted)return;
  const used=applyPlayerAction(crafted.world,id,{type:"use_bandage"},20);
  assert.equal(used.result.accepted,true);
  if(used.result.accepted){assert.equal(used.result.player.health,95);assert.equal(used.result.player.inventory.bandages,0);}
});

test("starvation damage begins only after hunger or thirst reaches zero", () => {
  const id="timing";
  let world=addPlayer(createSimulationWorld("timing",714,32,32),id);
  const p=world.players[id];
  world={...world,players:{...world.players,[id]:{...p,hunger:1,thirst:100,health:100,lastSurvivalTick:0}}};
  const before=advanceSurvival(world,599);
  assert.equal(before.players[id].hunger,1);
  assert.equal(before.players[id].health,100);
  const depleted=advanceSurvival(world,600);
  assert.equal(depleted.players[id].hunger,0);
  assert.equal(depleted.players[id].health,100);
  const after=advanceSurvival(depleted,700);
  assert.equal(after.players[id].health,99);
});


test("drinking from a water source restores thirst and consumes source capacity",()=>{
 const id="water-player";let world=addPlayer(createSimulationWorld("water",918,64,64),id);
 const source=Object.values(world.waterSources)[0];assert.ok(source);
 const player=world.players[id];
 world={...world,waterSources:{[source!.x+","+source!.z]:source!},players:{...world.players,[id]:{...player,position:{x:source!.x,y:0,z:source!.z},thirst:40}}};
 const result=applyPlayerAction(world,id,{type:"drink_water"},10);
 assert.equal(result.result.accepted,true);
 if(result.result.accepted){assert.equal(result.result.player.thirst,75);assert.equal(result.world.waterSources[source!.x+","+source!.z].remaining,source!.remaining-1);}
});

test("wooden chest deposits and withdraws resources atomically and is owner-only",()=>{
 const id="chest-owner";let world=addPlayer(createSimulationWorld("chest",919,64,64),id);
 const p=world.players[id];const cell=p.position.x+","+p.position.z;
 world={...world,players:{...world.players,[id]:{...p,inventory:{...p.inventory,wood:30,stone:10}}}};
 const built=applyPlayerAction(world,id,{type:"build_chest"},10);assert.equal(built.result.accepted,true);if(!built.result.accepted)return;
 const deposited=applyPlayerAction(built.world,id,{type:"deposit_item",item:"wood",amount:10},20);assert.equal(deposited.result.accepted,true);if(!deposited.result.accepted)return;
 assert.equal(deposited.result.player.inventory.wood,8);
 assert.equal(deposited.world.storageContainers[cell].inventory.wood,10);
 const taken=applyPlayerAction(deposited.world,id,{type:"withdraw_item",item:"wood",amount:4},30);assert.equal(taken.result.accepted,true);if(taken.result.accepted){assert.equal(taken.result.player.inventory.wood,12);assert.equal(taken.world.storageContainers[cell].inventory.wood,6);}
 const intruder=addPlayer(taken.world,"intruder");const denied=applyPlayerAction(intruder,"intruder",{type:"withdraw_item",item:"wood",amount:1},40);assert.equal(denied.result.accepted,false);if(!denied.result.accepted)assert.equal(denied.result.code,"NOT_CONTAINER_OWNER");
});

test("storage rejects over-capacity deposits without changing either inventory",()=>{
 const id="chest-full";let world=addPlayer(createSimulationWorld("chest-full",920,64,64),id);const p=world.players[id],cell=p.position.x+","+p.position.z;
 world={...world,players:{...world.players,[id]:{...p,inventory:{...p.inventory,wood:999}}},storageContainers:{[cell]:{id:"chest-"+cell,kind:"wooden_chest",x:p.position.x,z:p.position.z,ownerId:id,inventory:{...emptyInventory(),stone:299},capacity:300}}};
 const result=applyPlayerAction(world,id,{type:"deposit_item",item:"wood",amount:2},10);assert.equal(result.result.accepted,false);assert.equal(result.world.players[id].inventory.wood,999);
});


test("server configuration enforces sector bounds and computes world dimensions", async()=>{
 const {DEFAULT_SERVER_CONFIG,createServerWorldDimensions,validateServerConfig}=await import("../src/game/server-config");
 assert.equal(validateServerConfig(DEFAULT_SERVER_CONFIG),true);
 assert.deepEqual(createServerWorldDimensions(DEFAULT_SERVER_CONFIG),{width:384,depth:384});
 const large={...DEFAULT_SERVER_CONFIG,map:{...DEFAULT_SERVER_CONFIG.map,sectorsX:12,sectorsZ:12}};
 assert.deepEqual(createServerWorldDimensions(large),{width:1536,depth:1536});
 const invalid={...DEFAULT_SERVER_CONFIG,map:{...DEFAULT_SERVER_CONFIG.map,sectorsX:2}};
 assert.equal(validateServerConfig(invalid),false);
 assert.throws(()=>createServerWorldDimensions(invalid));
});

test("server economy multipliers are bounded and apply consistently", async()=>{
 const {effectiveGatherAmount,effectiveRecyclerOutput}=await import("../src/game/server-config");
 assert.equal(effectiveGatherAmount(2,1),2);
 assert.equal(effectiveGatherAmount(2,100),200);
 assert.equal(effectiveRecyclerOutput(3,2,5),30);
 assert.throws(()=>effectiveGatherAmount(1,101));
});

test("PvP policy and server capacity follow owner settings", async()=>{
 const {DEFAULT_SERVER_CONFIG,canDamagePlayer,isServerPlayerCapacityAvailable}=await import("../src/game/server-config");
 assert.equal(canDamagePlayer("a","b",DEFAULT_SERVER_CONFIG,false),true);
 const safe={...DEFAULT_SERVER_CONFIG,combat:{...DEFAULT_SERVER_CONFIG.combat,pvp:"disabled" as const}};
 assert.equal(canDamagePlayer("a","b",safe,false),false);
 assert.equal(canDamagePlayer("a","b",DEFAULT_SERVER_CONFIG,true),false);
 assert.equal(isServerPlayerCapacityAvailable(7,DEFAULT_SERVER_CONFIG),true);
 assert.equal(isServerPlayerCapacityAvailable(8,DEFAULT_SERVER_CONFIG),false);
});


test("new lobbies use validated configured sector dimensions and legacy resource multiplier",async()=>{
 const {configFromLegacyLobby,createConfiguredSimulationWorld}=await import("../src/game/server-config");
 const config=configFromLegacyLobby(7);
 const world=createConfiguredSimulationWorld("configured",1234,config);
 assert.equal(world.width,384);
 assert.equal(world.depth,384);
 assert.equal(world.resourceMultiplier,7);
 const invalid={...config,map:{...config.map,sectorsZ:13}};
 assert.throws(()=>createConfiguredSimulationWorld("invalid",1234,invalid));
});


test("server configuration rejects player limits outside database capacity",async()=>{
 const {DEFAULT_SERVER_CONFIG,validateServerConfig}=await import("../src/game/server-config");
 assert.equal(validateServerConfig({...DEFAULT_SERVER_CONFIG,maxPlayers:2}),true);
 assert.equal(validateServerConfig({...DEFAULT_SERVER_CONFIG,maxPlayers:32}),true);
 assert.equal(validateServerConfig({...DEFAULT_SERVER_CONFIG,maxPlayers:1}),false);
 assert.equal(validateServerConfig({...DEFAULT_SERVER_CONFIG,maxPlayers:33}),false);
});


test("server survival settings can disable hunger and thirst independently",()=>{
 const id="survival-settings";
 let world=addPlayer(createSimulationWorld("survival-settings",441,64,64),id);
 const p=world.players[id];
 world={...world,players:{...world.players,[id]:{...p,hunger:0,thirst:0,health:70,lastSurvivalTick:0}}};
 const disabled=advanceSurvival(world,1000,{hungerEnabled:false,thirstEnabled:false});
 assert.equal(disabled.players[id].hunger,100);
 assert.equal(disabled.players[id].thirst,100);
 assert.equal(disabled.players[id].health,70);
 assert.equal(disabled.players[id].alive,true);
 const hungerOnly=advanceSurvival(world,1000,{hungerEnabled:true,thirstEnabled:false});
 assert.equal(hungerOnly.players[id].hunger,0);
 assert.equal(hungerOnly.players[id].thirst,100);
 assert.ok(hungerOnly.players[id].health<70);
});

test("configured regeneration restores health only while survival needs are met",()=>{
 const id="regen-settings";
 let world=addPlayer(createSimulationWorld("regen-settings",442,64,64),id);
 const p=world.players[id];
 world={...world,players:{...world.players,[id]:{...p,health:90,hunger:100,thirst:100,lastSurvivalTick:0}}};
 const regenerated=advanceSurvival(world,500,{hungerEnabled:true,thirstEnabled:true,regenerationMultiplier:1});
 assert.equal(regenerated.players[id].health,91);
 const starving={...world,players:{...world.players,[id]:{...world.players[id],hunger:0}}};
 const noRegen=advanceSurvival(starving,500,{hungerEnabled:true,thirstEnabled:true,regenerationMultiplier:10});
 assert.equal(noRegen.players[id].health,85);
});


test("server day and night clock follows configured real-time lengths",async()=>{
 const {DEFAULT_SERVER_CONFIG,getWorldClock}=await import("../src/game/server-config");
 const config={...DEFAULT_SERVER_CONFIG,survival:{...DEFAULT_SERVER_CONFIG.survival,dayLengthMinutes:10,nightLengthMinutes:5}};
 assert.deepEqual(getWorldClock(0,config),{day:1,phase:"day",phaseProgress:0,cycleProgress:0,elapsedGameTicks:0});
 assert.equal(getWorldClock(6000,config).phase,"night");
 assert.equal(getWorldClock(9000,config).day,2);
 assert.equal(getWorldClock(9000,config).phase,"day");
 assert.throws(()=>getWorldClock(-1,config));
});


test("depleted resource nodes respawn on server time using configured multiplier",async()=>{
 const {advanceResourceRespawns}=await import("../src/game/simulation");
 let world=createSimulationWorld("resource-respawn",551,64,64,1,2);
 const node=Object.values(world.resources).find(n=>n.kind==="wood");assert.ok(node);
 const cell=node!.x+","+node!.z;
 world={...world,tick:99,resources:{...world.resources,[cell]:{...node!,remaining:0,respawnAtTick:100}}};
 const before=advanceResourceRespawns(world,99,2);
 assert.equal(before.resources[cell].remaining,0);
 const restored=advanceResourceRespawns(world,100,2);
 assert.equal(restored.resources[cell].remaining,3);
 assert.equal(restored.resources[cell].respawnAtTick,undefined);
 assert.equal(restored.revision,world.revision+1);
});

test("harvesting the last unit schedules a deterministic resource respawn",()=>{
 const id="gather-timer";
 let world=addPlayer(createSimulationWorld("gather-timer",552,64,64,1,4),id);
 const node=Object.values(world.resources).find(n=>n.kind==="wood"&&n.remaining===3);assert.ok(node);
 const cell=node!.x+","+node!.z;
 world={...world,players:{...world.players,[id]:{...world.players[id],position:{x:node!.x,y:0,z:node!.z},lastActionTick:0}}};
 let result=applyPlayerAction(world,id,{type:"harvest"},5);assert.equal(result.result.accepted,true);
 if(!result.result.accepted)return;
 let current=result.world;
 result=applyPlayerAction(current,id,{type:"harvest"},10);assert.equal(result.result.accepted,true);
 if(!result.result.accepted)return;
 result=applyPlayerAction(result.world,id,{type:"harvest"},15);assert.equal(result.result.accepted,true);
 if(!result.result.accepted)return;
 assert.equal(result.world.resources[cell].remaining,0);
 assert.equal(result.world.resources[cell].respawnAtTick,15+9000);
});


test("scrap harvesting uses its own configured multiplier rather than the general resource rate",()=>{
 const id="scrap-rate";
 let world=addPlayer(createSimulationWorld("scrap-rate",553,64,64,1,1,7),id);
 const node=Object.values(world.resources).find(n=>n.kind==="scrap");assert.ok(node);
 world={...world,players:{...world.players,[id]:{...world.players[id],position:{x:node!.x,y:0,z:node!.z}}}};
 const result=applyPlayerAction(world,id,{type:"harvest"},5);
 assert.equal(result.result.accepted,true);
 if(result.result.accepted)assert.equal(result.result.player.inventory.scrap,7);
});


test("scrap harvesting grants configured components and uses independent economy multipliers",()=>{
 const id="component-harvest";
 let world=addPlayer(createSimulationWorld("component-harvest",554,64,64,1,1,3,4,5),id);
 const node=Object.values(world.resources).find(n=>n.kind==="scrap");assert.ok(node);
 world={...world,players:{...world.players,[id]:{...world.players[id],position:{x:node!.x,y:0,z:node!.z}}}};
 const result=applyPlayerAction(world,id,{type:"harvest"},5);
 assert.equal(result.result.accepted,true);
 if(!result.result.accepted)return;
 assert.equal(result.result.player.inventory.scrap,3);
 const inventory=result.result.player.inventory;
 const componentCount=COMPONENT_ITEMS.reduce((sum,item)=>sum+inventory[item],0);
 assert.equal(componentCount,4);
});

test("recycler is owner-operated and converts components using configured output multiplier",()=>{
 const id="recycler-owner";
 let world=addPlayer(createSimulationWorld("recycler-owner",555,64,64,1,1,1,1,5),id);
 const p=world.players[id];
 world={...world,players:{...world.players,[id]:{...p,inventory:{...p.inventory,wood:20,metal_fragments:15,gears:2}}}};
 const built=applyPlayerAction(world,id,{type:"build_recycler"},5);
 assert.equal(built.result.accepted,true);
 if(!built.result.accepted)return;
 assert.equal(built.world.structures[p.position.x+","+p.position.z].kind,"recycler");
 const recycled=applyPlayerAction(built.world,id,{type:"recycle_item",item:"gears",amount:2},10);
 assert.equal(recycled.result.accepted,true);
 if(!recycled.result.accepted)return;
 assert.equal(recycled.result.player.inventory.gears,0);
 assert.equal(recycled.result.player.inventory.scrap,20);
 assert.equal(recycled.result.player.inventory.metal_fragments,20);
 const intruder=addPlayer(recycled.world,"recycler-intruder");
 const denied=applyPlayerAction(intruder,"recycler-intruder",{type:"recycle_item",item:"gears",amount:1},20);
 assert.equal(denied.result.accepted,false);
 if(!denied.result.accepted)assert.equal(denied.result.code,"NO_CONTAINER");
});
