import type { WorldPoint } from "./world";

export type ResourceKind = "wood" | "stone" | "berries" | "fiber" | "metal_fragments" | "scrap";
export type InventoryItem = ResourceKind | "bandages";
export type PlayerInventory = Record<InventoryItem, number>;
export type PlayerEquipment = { stoneAxeDurability: number; stonePickaxeDurability: number };
export const INVENTORY_ITEMS: readonly InventoryItem[] = ["wood","stone","berries","fiber","metal_fragments","scrap","bandages"];
export const CRAFTING_RECIPES = {
  stone_axe: { cost: { wood: 5, stone: 3, fiber: 2 }, durability: 50, experience: 15 },
  stone_pickaxe: { cost: { wood: 4, stone: 5, fiber: 2 }, durability: 50, experience: 15 },
  bandage: { cost: { fiber: 3, berries: 2 }, durability: 0, experience: 8 },
} as const;
export function emptyInventory(): PlayerInventory { return { wood:0,stone:0,berries:0,fiber:0,metal_fragments:0,scrap:0,bandages:0 }; }
export function normalizePlayerInventory(value: unknown): PlayerInventory {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string,unknown> : {};
  const result = emptyInventory();
  for (const item of INVENTORY_ITEMS) { const amount = source[item]; result[item] = Number.isSafeInteger(amount) && Number(amount) >= 0 ? Math.min(99999, Number(amount)) : 0; }
  return result;
}
function addExperience(player: PlayerState, amount: number): Pick<PlayerState,"experience"|"level"> {
  let experience = player.experience + amount, level = player.level;
  while (experience >= level * 100) { experience -= level * 100; level++; }
  return { experience, level };
}
export type PlayerState = {
  playerId: string; position: WorldPoint; inventory: PlayerInventory; shelters: number;
  health: number; hunger: number; thirst: number; alive: boolean; deaths: number;
  respawnAtTick: number | null; lastActionTick: number; lastSurvivalTick: number;
  hungerTickRemainder: number; thirstTickRemainder: number; healthTickRemainder: number;
  equipment: PlayerEquipment; experience: number; level: number;
};
export type ResourceNode = { id: string; kind: ResourceKind; x: number; z: number; remaining: number };
export type Structure = { id: string; kind: "shelter" | "campfire"; x: number; z: number; ownerId: string };
export type DroppedBag = { id: string; x: number; z: number; ownerId: string; inventory: PlayerInventory; createdTick: number };
export type SimulationWorld = {
  worldId: string; seed: number; width: number; depth: number; tick: number; revision: number;
  resourceMultiplier: number; players: Record<string, PlayerState>;
  resources: Record<string, ResourceNode>; structures: Record<string, Structure>;
  droppedBags: Record<string, DroppedBag>;
};
export type PlayerAction =
  | { type: "move"; dx: -1 | 0 | 1; dz: -1 | 0 | 1 }
  | { type: "harvest" | "eat_berries" | "build_shelter" | "build_campfire" | "loot_bag" | "respawn" | "craft_stone_axe" | "craft_stone_pickaxe" | "craft_bandage" | "use_bandage" };
export type ActionResult =
  | { accepted: true; revision: number; player: PlayerState; event: string; bag?: DroppedBag }
  | { accepted: false; code: "PLAYER_NOT_FOUND" | "INVALID_ACTION" | "OUT_OF_BOUNDS" | "COOLDOWN" | "NO_RESOURCE" | "INSUFFICIENT_RESOURCES" | "OCCUPIED" | "PLAYER_DEAD" | "PLAYER_ALIVE" | "RESPAWN_NOT_READY" | "NO_DROPPED_BAG" | "INVENTORY_LIMIT"; revision: number };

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
  const w = clamp(Math.floor(width), 16, 2048), d = clamp(Math.floor(depth), 16, 2048);
  const resources: Record<string, ResourceNode> = {};
  for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) {
    if (Math.abs(x - Math.floor(w / 2)) < 3 && Math.abs(z - Math.floor(d / 2)) < 3) continue;
    const roll = random01(seed, x, z);
    const kind: ResourceKind | null = roll > .965 ? "wood" : roll > .94 ? "stone" : roll > .91 ? "berries" : roll > .885 ? "fiber" : roll > .865 ? "metal_fragments" : roll > .85 ? "scrap" : null;
    if (kind) resources[key(x,z)] = { id: "res-" + key(x,z), kind, x, z, remaining: kind === "wood" ? 3 : 2 };
  }
  return { worldId, seed, width:w, depth:d, tick:0, revision:0, resourceMultiplier:normalizeResourceMultiplier(resourceMultiplier), players:{}, resources, structures:{}, droppedBags:{} };
}
export function addPlayer(world: SimulationWorld, playerId: string): SimulationWorld {
  if (!playerId || playerId.length > 128) throw new Error("Invalid player id.");
  if (world.players[playerId]) return world;
  const players = { ...world.players, [playerId]: {
    playerId, position:{x:Math.floor(world.width/2),y:0,z:Math.floor(world.depth/2)},
    inventory:emptyInventory(), equipment:{stoneAxeDurability:0,stonePickaxeDurability:0}, experience:0,level:1, shelters:0, health:100,hunger:100,thirst:100,
    alive:true,deaths:0,respawnAtTick:null,lastActionTick:-100,lastSurvivalTick:world.tick,
    hungerTickRemainder:0,thirstTickRemainder:0,healthTickRemainder:0,
  }};
  return {...world,players,revision:world.revision+1};
}
function dropInventory(world: SimulationWorld, player: PlayerState, tick: number): {player:PlayerState;bags:Record<string,DroppedBag>} {
  const hasItems = Object.values(player.inventory).some(v => v > 0);
  if (!hasItems) return {player,bags:world.droppedBags};
  const id = "bag-" + player.playerId + "-" + tick + "-" + world.revision;
  const bag: DroppedBag = {id,x:player.position.x,z:player.position.z,ownerId:player.playerId,inventory:normalizePlayerInventory(player.inventory),createdTick:tick};
  return {player:{...player,inventory:emptyInventory()},bags:{...world.droppedBags,[id]:bag}};
}
/** Advance needs only from trusted server ticks; clients cannot submit vitals. */
export function advanceSurvival(world: SimulationWorld, serverTick: number): SimulationWorld {
  if (!Number.isSafeInteger(serverTick) || serverTick <= world.tick) return world;
  let changed = false;
  const players = {...world.players}, droppedBags = {...(world.droppedBags ?? {})};
  for (const [id, current] of Object.entries(world.players)) {
    if (!current.alive) continue;
    const elapsed = Math.max(0,serverTick-(current.lastSurvivalTick ?? world.tick));
    if (elapsed < 1) continue;
    const hTicks=(current.hungerTickRemainder??0)+elapsed, tTicks=(current.thirstTickRemainder??0)+elapsed;
    const hunger=Math.max(0,current.hunger-Math.floor(hTicks/600));
    const thirst=Math.max(0,current.thirst-Math.floor(tTicks/400));
    const hungerUntilZero=current.hunger===0?0:Math.max(0,current.hunger*600-(current.hungerTickRemainder??0));
    const thirstUntilZero=current.thirst===0?0:Math.max(0,current.thirst*400-(current.thirstTickRemainder??0));
    const starvationStartsAt=Math.min(hungerUntilZero,thirstUntilZero);
    const starvingElapsed=Math.max(0,elapsed-starvationStartsAt);
    const starving=hunger===0||thirst===0;
    const healthTicks=starving?(current.healthTickRemainder??0)+starvingElapsed:0;
    const health=Math.max(0,current.health-(starving?Math.floor(healthTicks/100):0));
    let next:PlayerState={...current,hunger,thirst,health,lastSurvivalTick:serverTick,
      hungerTickRemainder:hTicks%600,thirstTickRemainder:tTicks%400,healthTickRemainder:starving?healthTicks%100:0};
    if(health===0){
      const dropped=dropInventory({...world,droppedBags},next,serverTick);
      next={...dropped.player,alive:false,deaths:current.deaths+1,respawnAtTick:serverTick+50};
      Object.assign(droppedBags,dropped.bags);
    }
    players[id]=next; changed=true;
  }
  return {...world,tick:serverTick,revision:changed?world.revision+1:world.revision,players,droppedBags};
}
export function applyPlayerAction(world:SimulationWorld,playerId:string,action:PlayerAction,serverTick:number):{world:SimulationWorld;result:ActionResult}{
  const player=world.players[playerId];
  if(!player)return{world,result:{accepted:false,code:"PLAYER_NOT_FOUND",revision:world.revision}};
  if(!action||typeof action!=="object"||!["move","harvest","eat_berries","build_shelter","build_campfire","loot_bag","respawn","craft_stone_axe","craft_stone_pickaxe","craft_bandage","use_bandage"].includes(action.type))
    return{world,result:{accepted:false,code:"INVALID_ACTION",revision:world.revision}};
  if(action.type==="respawn"){
    if(player.alive)return{world,result:{accepted:false,code:"PLAYER_ALIVE",revision:world.revision}};
    if(player.respawnAtTick!==null&&serverTick<player.respawnAtTick)return{world,result:{accepted:false,code:"RESPAWN_NOT_READY",revision:world.revision}};
    const next:PlayerState={...player,position:{x:Math.floor(world.width/2),y:0,z:Math.floor(world.depth/2)},inventory:normalizePlayerInventory(player.inventory),equipment:player.equipment??{stoneAxeDurability:0,stonePickaxeDurability:0},experience:player.experience??0,level:player.level??1,health:100,hunger:75,thirst:75,alive:true,respawnAtTick:null,lastActionTick:serverTick,lastSurvivalTick:serverTick,hungerTickRemainder:0,thirstTickRemainder:0,healthTickRemainder:0};
    const nextWorld={...world,tick:Math.max(world.tick,serverTick),revision:world.revision+1,players:{...world.players,[playerId]:next}};
    return{world:nextWorld,result:{accepted:true,revision:nextWorld.revision,player:next,event:"player.respawned"}};
  }
  if(!player.alive)return{world,result:{accepted:false,code:"PLAYER_DEAD",revision:world.revision}};
  const cooldown=action.type==="move"?2:5;
  if(!Number.isInteger(serverTick)||serverTick-player.lastActionTick<cooldown)return{world,result:{accepted:false,code:"COOLDOWN",revision:world.revision}};
  let nextPlayer:PlayerState={...player,position:{...player.position},inventory:normalizePlayerInventory(player.inventory),equipment:{stoneAxeDurability:player.equipment?.stoneAxeDurability??0,stonePickaxeDurability:player.equipment?.stonePickaxeDurability??0},experience:player.experience??0,level:player.level??1,lastActionTick:serverTick};
  let resources=world.resources,structures=world.structures,droppedBags=world.droppedBags??{},event="";
  if(action.type==="move"){
    if(![-1,0,1].includes(action.dx)||![-1,0,1].includes(action.dz)||(action.dx===0&&action.dz===0)||(action.dx!==0&&action.dz!==0))
      return{world,result:{accepted:false,code:"INVALID_ACTION",revision:world.revision}};
    const x=player.position.x+action.dx,z=player.position.z+action.dz;
    if(x<0||z<0||x>=world.width||z>=world.depth)return{world,result:{accepted:false,code:"OUT_OF_BOUNDS",revision:world.revision}};
    nextPlayer.position={...player.position,x,z};event="player.moved";
  }else if(action.type==="harvest"){
    const cell=key(player.position.x,player.position.z),node=world.resources[cell];
    if(!node||node.remaining<=0)return{world,result:{accepted:false,code:"NO_RESOURCE",revision:world.revision}};
    resources={...resources,[cell]:{...node,remaining:node.remaining-1}};
    const toolBonus=node.kind==="wood"&&nextPlayer.equipment.stoneAxeDurability>0?2:(["stone","metal_fragments","scrap"].includes(node.kind)&&nextPlayer.equipment.stonePickaxeDurability>0?2:0);
    const amount=Math.min(99999-nextPlayer.inventory[node.kind],world.resourceMultiplier+toolBonus);
    if(amount<=0)return{world,result:{accepted:false,code:"INVENTORY_LIMIT",revision:world.revision}};
    nextPlayer.inventory[node.kind]+=amount;
    if(node.kind==="wood"&&nextPlayer.equipment.stoneAxeDurability>0)nextPlayer.equipment.stoneAxeDurability--;
    if(["stone","metal_fragments","scrap"].includes(node.kind)&&nextPlayer.equipment.stonePickaxeDurability>0)nextPlayer.equipment.stonePickaxeDurability--;
    Object.assign(nextPlayer,addExperience(nextPlayer,5));event="resource.harvested";
  }else if(action.type==="eat_berries"){
    if(player.inventory.berries<1)return{world,result:{accepted:false,code:"INSUFFICIENT_RESOURCES",revision:world.revision}};
    nextPlayer.inventory.berries--;nextPlayer.hunger=Math.min(100,player.hunger+20);nextPlayer.thirst=Math.min(100,player.thirst+8);event="player.ate";
  }else if(action.type==="build_shelter"||action.type==="build_campfire"){
    const cell=key(player.position.x,player.position.z),kind=action.type==="build_shelter"?"shelter":"campfire";
    const wood=kind==="shelter"?8:5,stone=kind==="shelter"?4:2;
    if(structures[cell])return{world,result:{accepted:false,code:"OCCUPIED",revision:world.revision}};
    if(player.inventory.wood<wood||player.inventory.stone<stone)return{world,result:{accepted:false,code:"INSUFFICIENT_RESOURCES",revision:world.revision}};
    nextPlayer.inventory.wood-=wood;nextPlayer.inventory.stone-=stone;if(kind==="shelter")nextPlayer.shelters++;
    structures={...structures,[cell]:{id:kind+"-"+cell,kind,x:player.position.x,z:player.position.z,ownerId:playerId}};
    Object.assign(nextPlayer,addExperience(nextPlayer,20));event=kind==="shelter"?"structure.built":"structure.campfire_built";
  }else if(action.type==="loot_bag"){
    const bag=Object.values(droppedBags).find(item=>item.x===player.position.x&&item.z===player.position.z);
    if(!bag)return{world,result:{accepted:false,code:"NO_DROPPED_BAG",revision:world.revision}};
    const bagItems=normalizePlayerInventory(bag.inventory);
    for(const k of INVENTORY_ITEMS)if(nextPlayer.inventory[k]+bagItems[k]>99999)return{world,result:{accepted:false,code:"INVENTORY_LIMIT",revision:world.revision}};
    for(const k of INVENTORY_ITEMS)nextPlayer.inventory[k]+=bagItems[k];
    droppedBags={...droppedBags};delete droppedBags[bag.id];event="inventory.loot_collected";
  }else if(action.type==="craft_stone_axe"||action.type==="craft_stone_pickaxe"||action.type==="craft_bandage"){
    const recipe=action.type==="craft_stone_axe"?CRAFTING_RECIPES.stone_axe:action.type==="craft_stone_pickaxe"?CRAFTING_RECIPES.stone_pickaxe:CRAFTING_RECIPES.bandage;
    for(const [item,cost] of Object.entries(recipe.cost) as Array<[InventoryItem,number]>)if(nextPlayer.inventory[item]<cost)return{world,result:{accepted:false,code:"INSUFFICIENT_RESOURCES",revision:world.revision}};
    for(const [item,cost] of Object.entries(recipe.cost) as Array<[InventoryItem,number]>)nextPlayer.inventory[item]-=cost;
    if(action.type==="craft_stone_axe")nextPlayer.equipment.stoneAxeDurability=CRAFTING_RECIPES.stone_axe.durability;
    else if(action.type==="craft_stone_pickaxe")nextPlayer.equipment.stonePickaxeDurability=CRAFTING_RECIPES.stone_pickaxe.durability;
    else nextPlayer.inventory.bandages++;
    Object.assign(nextPlayer,addExperience(nextPlayer,recipe.experience));event="item.crafted";
  }else if(action.type==="use_bandage"){
    if(nextPlayer.inventory.bandages<1)return{world,result:{accepted:false,code:"INSUFFICIENT_RESOURCES",revision:world.revision}};
    if(nextPlayer.health>=100)return{world,result:{accepted:false,code:"INVALID_ACTION",revision:world.revision}};
    nextPlayer.inventory.bandages--;nextPlayer.health=Math.min(100,nextPlayer.health+35);Object.assign(nextPlayer,addExperience(nextPlayer,3));event="player.healed";
  }
  const nextWorld:SimulationWorld={...world,tick:Math.max(world.tick,serverTick),revision:world.revision+1,players:{...world.players,[playerId]:nextPlayer},resources,structures,droppedBags};
  return{world:nextWorld,result:{accepted:true,revision:nextWorld.revision,player:nextPlayer,event}};
}
