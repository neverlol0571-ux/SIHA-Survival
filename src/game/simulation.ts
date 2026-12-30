import type { WorldPoint } from "./world";

export type ResourceKind = "wood" | "stone" | "berries" | "fiber" | "metal_fragments" | "scrap";
export const COMPONENT_ITEMS = ["gears","metal_pipes","sewing_kits","rope","tech_trash"] as const;
export type ComponentItem = typeof COMPONENT_ITEMS[number];
export type InventoryItem = ResourceKind | ComponentItem | "bandages" | "water_bottle";
export type PlayerInventory = Record<InventoryItem, number>;
export type PlayerEquipment = { stoneAxeDurability: number; stonePickaxeDurability: number };
export const INVENTORY_ITEMS: readonly InventoryItem[] = ["wood","stone","berries","fiber","metal_fragments","scrap",...COMPONENT_ITEMS,"bandages","water_bottle"];
export const CRAFTING_RECIPES = {
  stone_axe: { cost: { wood: 5, stone: 3, fiber: 2 }, durability: 50, experience: 15 },
  stone_pickaxe: { cost: { wood: 4, stone: 5, fiber: 2 }, durability: 50, experience: 15 },
  bandage: { cost: { fiber: 3, berries: 2 }, durability: 0, experience: 8 },
} as const;
export function emptyInventory(): PlayerInventory { return { wood:0,stone:0,berries:0,fiber:0,metal_fragments:0,scrap:0,gears:0,metal_pipes:0,sewing_kits:0,rope:0,tech_trash:0,bandages:0,water_bottle:0 }; }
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
  hungerTickRemainder: number; thirstTickRemainder: number; healthTickRemainder: number; healthRegenTickRemainder?: number;
  equipment: PlayerEquipment; experience: number; level: number;
};
export type BiomeKind = "ocean" | "beach" | "forest" | "plains" | "rocklands" | "swamp" | "drylands";
export type ResourceNode = { id: string; kind: ResourceKind; biome?: BiomeKind; x: number; z: number; remaining: number; respawnAtTick?: number };
export type Structure = { id: string; kind: "shelter" | "campfire" | "recycler"; x: number; z: number; ownerId: string };
export type StorageContainer = { id:string; kind:"wooden_chest"; x:number; z:number; ownerId:string; inventory:PlayerInventory; capacity:number };
export type WaterSource = { id:string; x:number; z:number; remaining:number; capacity:number; respawnAtTick?:number };
export type DroppedBag = { id: string; x: number; z: number; ownerId: string; inventory: PlayerInventory; createdTick: number };
export type SimulationWorld = {
  worldId: string; seed: number; width: number; depth: number; tick: number; revision: number;
  resourceMultiplier: number; gatherRespawnMultiplier?: number; scrapMultiplier?: number; componentMultiplier?: number; recyclerMultiplier?: number; experienceMultiplier?: number; craftingCostMultiplier?: number; buildingCostMultiplier?: number; players: Record<string, PlayerState>;
  resources: Record<string, ResourceNode>; structures: Record<string, Structure>;
  storageContainers: Record<string,StorageContainer>; waterSources: Record<string,WaterSource>;
  droppedBags: Record<string, DroppedBag>;
};
export type PlayerAction =
  | { type: "move"; dx: -1 | 0 | 1; dz: -1 | 0 | 1 }
  | { type: "harvest"; x?: number; z?: number }
  | { type: "loot_bag"; x?: number; z?: number }
  | { type: "eat_berries" | "build_shelter" | "build_campfire" | "build_chest" | "build_recycler" | "respawn" | "craft_stone_axe" | "craft_stone_pickaxe" | "craft_bandage" | "use_bandage" | "drink_water" | "fill_water_bottle" | "drink_water_bottle" }
  | { type: "deposit_item" | "withdraw_item"; item: InventoryItem; amount: number }
  | { type: "recycle_item"; item: ComponentItem; amount: number };
export type ActionResult =
  | { accepted: true; revision: number; player: PlayerState; event: string; bag?: DroppedBag }
  | { accepted: false; code: "PLAYER_NOT_FOUND" | "INVALID_ACTION" | "OUT_OF_BOUNDS" | "COOLDOWN" | "NO_RESOURCE" | "INSUFFICIENT_RESOURCES" | "OCCUPIED" | "PLAYER_DEAD" | "PLAYER_ALIVE" | "RESPAWN_NOT_READY" | "NO_DROPPED_BAG" | "INVENTORY_LIMIT" | "NO_WATER" | "NO_CONTAINER" | "NOT_CONTAINER_OWNER" | "CONTAINER_FULL" | "CONTAINER_EMPTY"; revision: number };

const key = (x: number, z: number) => x + "," + z;
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
function random01(seed: number, x: number, z: number): number {
  const value = Math.sin(seed * 12.9898 + x * 78.233 + z * 37.719) * 43758.5453;
  return value - Math.floor(value);
}
export function biomeAt(seed:number,x:number,z:number):BiomeKind {
  const broad=Math.sin((x+seed*3)*.035)+Math.cos((z-seed)*.041)+Math.sin((x+z)*.019);
  const detail=Math.sin((x*2.7+z)*.17)*Math.cos((z*2.1-x)*.13);
  const elevation=broad+detail*.32;
  const moisture=Math.sin((x-seed)*.027)+Math.cos((z+seed)*.031);
  if(elevation<-.82)return "ocean";
  if(elevation<-.48)return "beach";
  if(elevation>1.25)return "rocklands";
  if(moisture>1.15)return "swamp";
  if(moisture<-.85)return "drylands";
  if(detail>.38)return "forest";
  return "plains";
}
export function normalizeResourceMultiplier(value: unknown): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? Math.max(1, Math.min(100, parsed)) : 1;
}
export function createSimulationWorld(worldId: string, seed: number, width = 128, depth = 128, resourceMultiplier = 1, gatherRespawnMultiplier = 1, scrapMultiplier = 1, componentMultiplier = 1, recyclerMultiplier = 1): SimulationWorld {
  const w = clamp(Math.floor(width), 16, 2048), d = clamp(Math.floor(depth), 16, 2048);
  const resources: Record<string, ResourceNode> = {};
  const waterSources:Record<string,WaterSource>={};
  for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) {
    if (Math.abs(x - Math.floor(w / 2)) < 3 && Math.abs(z - Math.floor(d / 2)) < 3) continue;
    const roll = random01(seed, x, z), biome=biomeAt(seed,x,z), cell=key(x,z);
    if(biome==="swamp"&&roll<.012)waterSources[cell]={id:"water-"+cell,x,z,remaining:100,capacity:100};
    else if(biome==="beach"&&roll<.002)waterSources[cell]={id:"water-"+cell,x,z,remaining:100,capacity:100};
    let kind:ResourceKind|null=null;
    if(biome==="forest")kind=roll>.79?"wood":roll>.91?"berries":roll>.95?"fiber":null;
    else if(biome==="rocklands")kind=roll>.80?"stone":roll>.91?"metal_fragments":roll>.965?"scrap":null;
    else if(biome==="swamp")kind=roll>.84?"fiber":roll>.94?"berries":null;
    else if(biome==="drylands")kind=roll>.91?"stone":roll>.955?"scrap":null;
    else if(biome==="plains")kind=roll>.93?"berries":roll>.965?"fiber":null;
    if(kind)resources[cell]={id:"res-"+cell,kind,biome,x,z,remaining:kind==="wood"?3:2};
  }
  return { worldId, seed, width:w, depth:d, tick:0, revision:0, resourceMultiplier:normalizeResourceMultiplier(resourceMultiplier), gatherRespawnMultiplier:Number.isInteger(gatherRespawnMultiplier)?Math.max(1,Math.min(100,gatherRespawnMultiplier)):1, scrapMultiplier:Number.isInteger(scrapMultiplier)?Math.max(1,Math.min(100,scrapMultiplier)):1, componentMultiplier:Number.isInteger(componentMultiplier)?Math.max(1,Math.min(100,componentMultiplier)):1, recyclerMultiplier:Number.isInteger(recyclerMultiplier)?Math.max(1,Math.min(100,recyclerMultiplier)):1, players:{}, resources, structures:{}, storageContainers:{}, waterSources, droppedBags:{} };
}
function findSafeSpawn(world:SimulationWorld,originX=Math.floor(world.width/2),originZ=Math.floor(world.depth/2),excludePlayerId?:string):{x:number;y:number;z:number}{
  const occupied=(x:number,z:number)=>!!world.structures[key(x,z)]||!!world.storageContainers[key(x,z)]||Object.entries(world.players).some(([id,player])=>id!==excludePlayerId&&player.alive&&player.position.x===x&&player.position.z===z);
  for(let radius=0;radius<Math.max(world.width,world.depth);radius++){
    for(let dz=-radius;dz<=radius;dz++)for(let dx=-radius;dx<=radius;dx++){
      if(Math.max(Math.abs(dx),Math.abs(dz))!==radius)continue;
      const x=originX+dx,z=originZ+dz;
      if(x>=0&&z>=0&&x<world.width&&z<world.depth&&biomeAt(world.seed,x,z)!=="ocean"&&!occupied(x,z))return{x,y:0,z};
    }
  }
  for(let z=0;z<world.depth;z++)for(let x=0;x<world.width;x++)if(biomeAt(world.seed,x,z)!=="ocean"&&!occupied(x,z))return{x,y:0,z};
  return{x:Math.max(0,Math.min(world.width-1,originX)),y:0,z:Math.max(0,Math.min(world.depth-1,originZ))};
}
export function addPlayer(world: SimulationWorld, playerId: string): SimulationWorld {
  if (!playerId || playerId.length > 128) throw new Error("Invalid player id.");
  if (world.players[playerId]) return world;
  const players = { ...world.players, [playerId]: {
    playerId, position:findSafeSpawn(world),
    inventory:emptyInventory(), equipment:{stoneAxeDurability:0,stonePickaxeDurability:0}, experience:0,level:1, shelters:0, health:100,hunger:100,thirst:100,
    alive:true,deaths:0,respawnAtTick:null,lastActionTick:-100,lastSurvivalTick:world.tick,
    hungerTickRemainder:0,thirstTickRemainder:0,healthTickRemainder:0,healthRegenTickRemainder:0,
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
export type SurvivalSimulationRules = {
  hungerEnabled?: boolean;
  thirstEnabled?: boolean;
  regenerationMultiplier?: number;
  environmentDamageMultiplier?: number;
  keepInventoryOnDeath?: boolean;
};

/** Advance needs only from trusted server ticks; clients cannot submit vitals. */
export function advanceSurvival(world: SimulationWorld, serverTick: number, rules: SurvivalSimulationRules = {}): SimulationWorld {
  if (!Number.isSafeInteger(serverTick) || serverTick <= world.tick) return world;
  const hungerEnabled = rules.hungerEnabled ?? true;
  const thirstEnabled = rules.thirstEnabled ?? true;
  const regenerationMultiplier = Number.isFinite(rules.regenerationMultiplier)
    ? Math.max(0, Math.min(10, rules.regenerationMultiplier!)) : 0;
  let changed = false;
  const players = {...world.players}, droppedBags = {...(world.droppedBags ?? {})};
  for (const [id, current] of Object.entries(world.players)) {
    if (!current.alive) continue;
    const elapsed = Math.max(0,serverTick-(current.lastSurvivalTick ?? world.tick));
    if (elapsed < 1) continue;
    const hTicks = hungerEnabled ? (current.hungerTickRemainder??0)+elapsed : 0;
    const tTicks = thirstEnabled ? (current.thirstTickRemainder??0)+elapsed : 0;
    const hunger = hungerEnabled ? Math.max(0,current.hunger-Math.floor(hTicks/600)) : 100;
    const thirst = thirstEnabled ? Math.max(0,current.thirst-Math.floor(tTicks/400)) : 100;
    const hungerUntilZero = !hungerEnabled ? Number.POSITIVE_INFINITY : current.hunger===0 ? 0 : Math.max(0,current.hunger*600-(current.hungerTickRemainder??0));
    const thirstUntilZero = !thirstEnabled ? Number.POSITIVE_INFINITY : current.thirst===0 ? 0 : Math.max(0,current.thirst*400-(current.thirstTickRemainder??0));
    const starvationStartsAt = Math.min(hungerUntilZero,thirstUntilZero);
    const starvingElapsed = Math.max(0,elapsed-starvationStartsAt);
    const starving = (hungerEnabled && hunger===0)||(thirstEnabled && thirst===0);
    const healthTicks = starving ? (current.healthTickRemainder??0)+starvingElapsed : 0;
    const environmentDamageMultiplier = Number.isFinite(rules.environmentDamageMultiplier) ? Math.max(0, Math.min(10, rules.environmentDamageMultiplier!)) : 1;
    const starvationDamage = starving ? Math.floor(healthTicks/100 * environmentDamageMultiplier) : 0;
    const regenTicks = !starving && regenerationMultiplier>0 && current.health<100
      ? (current.healthRegenTickRemainder??0)+elapsed : 0;
    const regenInterval = regenerationMultiplier>0 ? Math.max(1,Math.round(500/regenerationMultiplier)) : Number.POSITIVE_INFINITY;
    const regeneration = regenInterval===Number.POSITIVE_INFINITY ? 0 : Math.floor(regenTicks/regenInterval);
    const health = Math.max(0,Math.min(100,current.health-starvationDamage+regeneration));
    let next:PlayerState={...current,hunger,thirst,health,lastSurvivalTick:serverTick,
      hungerTickRemainder:hungerEnabled?hTicks%600:0,
      thirstTickRemainder:thirstEnabled?tTicks%400:0,
      healthTickRemainder:starving?healthTicks%100:0,
      healthRegenTickRemainder:!starving&&regenerationMultiplier>0?regenTicks%regenInterval:0};
    if(health===0){
      if(rules.keepInventoryOnDeath){
        next={...next,alive:false,deaths:current.deaths+1,respawnAtTick:serverTick+50};
      }else{
        const dropped=dropInventory({...world,droppedBags},next,serverTick);
        next={...dropped.player,alive:false,deaths:current.deaths+1,respawnAtTick:serverTick+50};
        Object.assign(droppedBags,dropped.bags);
      }
    }
    players[id]=next; changed=true;
  }
  return {...world,tick:serverTick,revision:changed?world.revision+1:world.revision,players,droppedBags};
}

/** Restore depleted resource nodes using trusted server ticks. Base respawn is one hour at 1x. */
export function advanceResourceRespawns(world:SimulationWorld,serverTick:number,gatherRespawnMultiplier=1):SimulationWorld {
  if(!Number.isSafeInteger(serverTick)||serverTick<world.tick||!Number.isInteger(gatherRespawnMultiplier)||gatherRespawnMultiplier<1||gatherRespawnMultiplier>100)return world;
  let resources=world.resources,waterSources=world.waterSources??{},changed=false;
  for(const [cell,node] of Object.entries(world.resources)){
    if(node.remaining!==0||!Number.isSafeInteger(node.respawnAtTick)||serverTick<(node.respawnAtTick as number))continue;
    if(!changed)resources={...resources};
    resources[cell]={...node,remaining:node.kind==="wood"?3:2,respawnAtTick:undefined};
    changed=true;
  }
  for(const [cell,source] of Object.entries(waterSources)){
    if(source.remaining!==0||!Number.isSafeInteger(source.respawnAtTick)||serverTick<(source.respawnAtTick as number))continue;
    if(!changed){resources={...resources};waterSources={...waterSources};}
    waterSources[cell]={...source,remaining:source.capacity,respawnAtTick:undefined};changed=true;
  }
  return changed?{...world,tick:Math.max(world.tick,serverTick),revision:world.revision+1,resources,waterSources}:world;
}


/** Expire abandoned death bags after one real-world hour (server ticks are 100 ms). */
export function advanceDroppedBagDecay(world:SimulationWorld,serverTick:number,lifetimeTicks=36_000):SimulationWorld {
  if(!Number.isSafeInteger(serverTick)||serverTick<world.tick||!Number.isSafeInteger(lifetimeTicks)||lifetimeTicks<1)return world;
  const current=world.droppedBags??{};
  let next:Record<string,DroppedBag>|null=null;
  for(const [id,bag] of Object.entries(current)){
    if(!Number.isSafeInteger(bag.createdTick)||serverTick-bag.createdTick<lifetimeTicks)continue;
    if(!next)next={...current};
    delete next[id];
  }
  if(!next&&serverTick===world.tick)return world;
  return {...world,tick:Math.max(world.tick,serverTick),revision:next?world.revision+1:world.revision,droppedBags:next??current};
}

export function applyPlayerAction(world:SimulationWorld,playerId:string,action:PlayerAction,serverTick:number):{world:SimulationWorld;result:ActionResult}{
  const player=world.players[playerId];
  if(!player)return{world,result:{accepted:false,code:"PLAYER_NOT_FOUND",revision:world.revision}};
  if(!action||typeof action!=="object"||!["move","harvest","eat_berries","build_shelter","build_campfire","build_chest","build_recycler","recycle_item","loot_bag","respawn","craft_stone_axe","craft_stone_pickaxe","craft_bandage","use_bandage","drink_water","fill_water_bottle","drink_water_bottle","use_campfire","rest_at_shelter","deposit_item","withdraw_item"].includes(action.type))
    return{world,result:{accepted:false,code:"INVALID_ACTION",revision:world.revision}};
  if(action.type==="respawn"){
    if(player.alive)return{world,result:{accepted:false,code:"PLAYER_ALIVE",revision:world.revision}};
    if(player.respawnAtTick!==null&&serverTick<player.respawnAtTick)return{world,result:{accepted:false,code:"RESPAWN_NOT_READY",revision:world.revision}};
    const next:PlayerState={...player,position:findSafeSpawn(world,Math.floor(world.width/2),Math.floor(world.depth/2),playerId),inventory:normalizePlayerInventory(player.inventory),equipment:player.equipment??{stoneAxeDurability:0,stonePickaxeDurability:0},experience:player.experience??0,level:player.level??1,health:100,hunger:75,thirst:75,alive:true,respawnAtTick:null,lastActionTick:serverTick,lastSurvivalTick:serverTick,hungerTickRemainder:0,thirstTickRemainder:0,healthTickRemainder:0};
    const nextWorld={...world,tick:Math.max(world.tick,serverTick),revision:world.revision+1,players:{...world.players,[playerId]:next}};
    return{world:nextWorld,result:{accepted:true,revision:nextWorld.revision,player:next,event:"player.respawned"}};
  }
  if(!player.alive)return{world,result:{accepted:false,code:"PLAYER_DEAD",revision:world.revision}};
  const cooldown=action.type==="move"?2:5;
  if(!Number.isInteger(serverTick)||serverTick-player.lastActionTick<cooldown)return{world,result:{accepted:false,code:"COOLDOWN",revision:world.revision}};
  let nextPlayer:PlayerState={...player,position:{...player.position},inventory:normalizePlayerInventory(player.inventory),equipment:{stoneAxeDurability:player.equipment?.stoneAxeDurability??0,stonePickaxeDurability:player.equipment?.stonePickaxeDurability??0},experience:player.experience??0,level:player.level??1,lastActionTick:serverTick};
  let resources=world.resources,structures=world.structures,droppedBags=world.droppedBags??{},storageContainers=world.storageContainers??{},waterSources=world.waterSources??{},event="";
  if(action.type==="move"){
    if(![-1,0,1].includes(action.dx)||![-1,0,1].includes(action.dz)||(action.dx===0&&action.dz===0))
      return{world,result:{accepted:false,code:"INVALID_ACTION",revision:world.revision}};
    const x=player.position.x+action.dx,z=player.position.z+action.dz;
    if(x<0||z<0||x>=world.width||z>=world.depth)return{world,result:{accepted:false,code:"OUT_OF_BOUNDS",revision:world.revision}};
    const blocked=(tx:number,tz:number)=>biomeAt(world.seed,tx,tz)==="ocean"||!!structures[key(tx,tz)]||!!storageContainers[key(tx,tz)]||Object.entries(world.players).some(([id,other])=>id!==playerId&&other.alive&&other.position.x===tx&&other.position.z===tz);
    if(blocked(x,z)||(action.dx!==0&&action.dz!==0&&(blocked(player.position.x+action.dx,player.position.z)||blocked(player.position.x,player.position.z+action.dz))))return{world,result:{accepted:false,code:"OCCUPIED",revision:world.revision}};
    nextPlayer.position={...player.position,x,z};event="player.moved";
  }else if(action.type==="harvest"){
    const targetX=action.x===undefined?player.position.x:action.x,targetZ=action.z===undefined?player.position.z:action.z;
    if(!Number.isInteger(targetX)||!Number.isInteger(targetZ)||Math.abs(targetX-player.position.x)+Math.abs(targetZ-player.position.z)>3||targetX<0||targetZ<0||targetX>=world.width||targetZ>=world.depth)return{world,result:{accepted:false,code:"OUT_OF_BOUNDS",revision:world.revision}};
    const cell=key(targetX,targetZ),node=world.resources[cell];
    if(!node||node.remaining<=0)return{world,result:{accepted:false,code:"NO_RESOURCE",revision:world.revision}};
    const remaining=node.remaining-1;const respawnAtTick=remaining===0?serverTick+Math.max(1,Math.floor(36_000/Math.max(1,Math.min(100,world.gatherRespawnMultiplier??1)))):node.respawnAtTick;resources={...resources,[cell]:{...node,remaining,...(respawnAtTick===undefined?{}:{respawnAtTick})}};
    const toolBonus=node.kind==="wood"&&nextPlayer.equipment.stoneAxeDurability>0?2:(["stone","metal_fragments","scrap"].includes(node.kind)&&nextPlayer.equipment.stonePickaxeDurability>0?2:0);
    const gatherBase=node.kind==="scrap"?(world.scrapMultiplier??world.resourceMultiplier):world.resourceMultiplier;const amount=Math.min(99999-nextPlayer.inventory[node.kind],gatherBase+toolBonus);
    const componentItem=node.kind==="scrap"?COMPONENT_ITEMS[Math.floor(random01(world.seed,node.x+17,node.z+31)*COMPONENT_ITEMS.length)]:null;
    const componentAmount=componentItem?Math.min(99999-nextPlayer.inventory[componentItem],world.componentMultiplier??1):0;
    if(amount<=0||(componentItem&&componentAmount<=0))return{world,result:{accepted:false,code:"INVENTORY_LIMIT",revision:world.revision}};
    nextPlayer.inventory[node.kind]+=amount;
    if(componentItem)nextPlayer.inventory[componentItem]+=componentAmount;
    if(node.kind==="wood"&&nextPlayer.equipment.stoneAxeDurability>0)nextPlayer.equipment.stoneAxeDurability--;
    if(["stone","metal_fragments","scrap"].includes(node.kind)&&nextPlayer.equipment.stonePickaxeDurability>0)nextPlayer.equipment.stonePickaxeDurability--;
    Object.assign(nextPlayer,addExperience(nextPlayer,5*(world.experienceMultiplier??1)));event="resource.harvested";
  }else if(action.type==="eat_berries"){
    if(player.inventory.berries<1)return{world,result:{accepted:false,code:"INSUFFICIENT_RESOURCES",revision:world.revision}};
    nextPlayer.inventory.berries--;nextPlayer.hunger=Math.min(100,player.hunger+20);nextPlayer.thirst=Math.min(100,player.thirst+8);event="player.ate";
  }else if(action.type==="build_shelter"||action.type==="build_campfire"||action.type==="build_chest"||action.type==="build_recycler"){
    const cell=key(player.position.x,player.position.z),kind=action.type==="build_shelter"?"shelter":action.type==="build_campfire"?"campfire":action.type==="build_chest"?"chest":"recycler";
    const costMultiplier=world.buildingCostMultiplier??1;
    const wood=Math.ceil((kind==="shelter"?8:kind==="campfire"?5:kind==="chest"?12:20)*costMultiplier);
    const stone=Math.ceil((kind==="shelter"?4:kind==="campfire"?2:kind==="chest"?4:0)*costMultiplier);
    const metal=Math.ceil((kind==="recycler"?15:0)*costMultiplier);
    if(structures[cell]||storageContainers[cell])return{world,result:{accepted:false,code:"OCCUPIED",revision:world.revision}};
    if(player.inventory.wood<wood||player.inventory.stone<stone||player.inventory.metal_fragments<metal)return{world,result:{accepted:false,code:"INSUFFICIENT_RESOURCES",revision:world.revision}};
    nextPlayer.inventory.wood-=wood;nextPlayer.inventory.stone-=stone;nextPlayer.inventory.metal_fragments-=metal;if(kind==="shelter")nextPlayer.shelters++;
    if(kind==="chest")storageContainers={...storageContainers,[cell]:{id:"chest-"+cell,kind:"wooden_chest",x:player.position.x,z:player.position.z,ownerId:playerId,inventory:emptyInventory(),capacity:300}};
    else structures={...structures,[cell]:{id:kind+"-"+cell,kind,x:player.position.x,z:player.position.z,ownerId:playerId}};
    Object.assign(nextPlayer,addExperience(nextPlayer,20*(world.experienceMultiplier??1)));event=kind==="shelter"?"structure.built":kind==="campfire"?"structure.campfire_built":kind==="chest"?"storage.chest_built":"structure.recycler_built";
  }else if(action.type==="recycle_item"){
    if(!COMPONENT_ITEMS.includes(action.item)||!Number.isSafeInteger(action.amount)||action.amount<1||action.amount>99999)return{world,result:{accepted:false,code:"INVALID_ACTION",revision:world.revision}};
    const cell=key(player.position.x,player.position.z),machine=structures[cell];
    if(!machine||machine.kind!=="recycler"||machine.ownerId!==playerId)return{world,result:{accepted:false,code:"NO_CONTAINER",revision:world.revision}};
    if(nextPlayer.inventory[action.item]<action.amount)return{world,result:{accepted:false,code:"INSUFFICIENT_RESOURCES",revision:world.revision}};
    const yields:Record<ComponentItem,{scrap:number;metal_fragments:number;fiber:number}>={gears:{scrap:2,metal_fragments:2,fiber:0},metal_pipes:{scrap:1,metal_fragments:3,fiber:0},sewing_kits:{scrap:1,metal_fragments:0,fiber:2},rope:{scrap:0,metal_fragments:0,fiber:3},tech_trash:{scrap:5,metal_fragments:5,fiber:0}};
    const recipe=yields[action.item],rate=world.recyclerMultiplier??1;
    const scrapOut=recipe.scrap*action.amount*rate,metalOut=recipe.metal_fragments*action.amount*rate,fiberOut=recipe.fiber*action.amount*rate;
    if(nextPlayer.inventory.scrap+scrapOut>99999||nextPlayer.inventory.metal_fragments+metalOut>99999||nextPlayer.inventory.fiber+fiberOut>99999)return{world,result:{accepted:false,code:"INVENTORY_LIMIT",revision:world.revision}};
    nextPlayer.inventory[action.item]-=action.amount;nextPlayer.inventory.scrap+=scrapOut;nextPlayer.inventory.metal_fragments+=metalOut;nextPlayer.inventory.fiber+=fiberOut;event="recycler.items_processed";
  }else if(action.type==="loot_bag"){
    const targetX=action.x===undefined?player.position.x:action.x,targetZ=action.z===undefined?player.position.z:action.z;
    if(!Number.isInteger(targetX)||!Number.isInteger(targetZ)||Math.hypot(targetX-player.position.x,targetZ-player.position.z)>2.5)return{world,result:{accepted:false,code:"OUT_OF_REACH",revision:world.revision}};
    const bag=Object.values(droppedBags).filter(item=>Math.hypot(item.x-targetX,item.z-targetZ)<=0.75).sort((a,b)=>Math.hypot(a.x-player.position.x,a.z-player.position.z)-Math.hypot(b.x-player.position.x,b.z-player.position.z))[0];
    if(!bag)return{world,result:{accepted:false,code:"NO_DROPPED_BAG",revision:world.revision}};
    const bagItems=normalizePlayerInventory(bag.inventory);
    for(const k of INVENTORY_ITEMS)if(nextPlayer.inventory[k]+bagItems[k]>99999)return{world,result:{accepted:false,code:"INVENTORY_LIMIT",revision:world.revision}};
    for(const k of INVENTORY_ITEMS)nextPlayer.inventory[k]+=bagItems[k];
    droppedBags={...droppedBags};delete droppedBags[bag.id];event="inventory.loot_collected";
  }else if(action.type==="craft_stone_axe"||action.type==="craft_stone_pickaxe"||action.type==="craft_bandage"){
    const recipe=action.type==="craft_stone_axe"?CRAFTING_RECIPES.stone_axe:action.type==="craft_stone_pickaxe"?CRAFTING_RECIPES.stone_pickaxe:CRAFTING_RECIPES.bandage;
    const costMultiplier=world.craftingCostMultiplier??1;
    const costs=Object.entries(recipe.cost).map(([item,cost])=>[item,Math.ceil(cost*costMultiplier)] as [InventoryItem,number]);
    for(const [item,cost] of costs)if(nextPlayer.inventory[item]<cost)return{world,result:{accepted:false,code:"INSUFFICIENT_RESOURCES",revision:world.revision}};
    for(const [item,cost] of costs)nextPlayer.inventory[item]-=cost;
    if(action.type==="craft_stone_axe")nextPlayer.equipment.stoneAxeDurability=CRAFTING_RECIPES.stone_axe.durability;
    else if(action.type==="craft_stone_pickaxe")nextPlayer.equipment.stonePickaxeDurability=CRAFTING_RECIPES.stone_pickaxe.durability;
    else nextPlayer.inventory.bandages++;
    Object.assign(nextPlayer,addExperience(nextPlayer,recipe.experience*(world.experienceMultiplier??1)));event="item.crafted";
  }else if(action.type==="drink_water"){
    const targetX=action.x===undefined?player.position.x:action.x,targetZ=action.z===undefined?player.position.z:action.z;
    if(!Number.isInteger(targetX)||!Number.isInteger(targetZ)||Math.abs(targetX-player.position.x)+Math.abs(targetZ-player.position.z)>3||targetX<0||targetZ<0||targetX>=world.width||targetZ>=world.depth)return{world,result:{accepted:false,code:"OUT_OF_BOUNDS",revision:world.revision}};
    const cell=key(targetX,targetZ),source=waterSources[cell];
    if(!source||source.remaining<=0)return{world,result:{accepted:false,code:"NO_WATER",revision:world.revision}};
    if(nextPlayer.thirst>=100)return{world,result:{accepted:false,code:"INVALID_ACTION",revision:world.revision}};
    const remaining=source.remaining-1;waterSources={...waterSources,[cell]:{...source,remaining,...(remaining===0?{respawnAtTick:serverTick+Math.max(1,Math.floor(36_000/Math.max(1,Math.min(100,world.gatherRespawnMultiplier??1))))}:{})}};
    nextPlayer.thirst=Math.min(100,nextPlayer.thirst+35);event="player.drank_water";
  }else if(action.type==="fill_water_bottle"){
    const targetX=action.x===undefined?player.position.x:action.x,targetZ=action.z===undefined?player.position.z:action.z;
    if(!Number.isInteger(targetX)||!Number.isInteger(targetZ)||Math.abs(targetX-player.position.x)+Math.abs(targetZ-player.position.z)>3||targetX<0||targetZ<0||targetX>=world.width||targetZ>=world.depth)return{world,result:{accepted:false,code:"OUT_OF_BOUNDS",revision:world.revision}};
    const cell=key(targetX,targetZ),source=waterSources[cell];
    if(!source||source.remaining<=0)return{world,result:{accepted:false,code:"NO_WATER",revision:world.revision}};
    if(nextPlayer.inventory.water_bottle>=20)return{world,result:{accepted:false,code:"INVENTORY_LIMIT",revision:world.revision}};
    const remaining=source.remaining-1;waterSources={...waterSources,[cell]:{...source,remaining,...(remaining===0?{respawnAtTick:serverTick+Math.max(1,Math.floor(36_000/Math.max(1,Math.min(100,world.gatherRespawnMultiplier??1))))}:{})}};
    nextPlayer.inventory.water_bottle++;event="water.bottle_filled";
  }else if(action.type==="drink_water_bottle"){
    if(nextPlayer.inventory.water_bottle<1)return{world,result:{accepted:false,code:"INSUFFICIENT_RESOURCES",revision:world.revision}};
    if(nextPlayer.thirst>=100)return{world,result:{accepted:false,code:"INVALID_ACTION",revision:world.revision}};
    nextPlayer.inventory.water_bottle--;nextPlayer.thirst=Math.min(100,nextPlayer.thirst+45);event="player.drank_bottled_water";
  }else if(action.type==="deposit_item"||action.type==="withdraw_item"){
    if(!INVENTORY_ITEMS.includes(action.item)||!Number.isSafeInteger(action.amount)||action.amount<1||action.amount>99999)
      return{world,result:{accepted:false,code:"INVALID_ACTION",revision:world.revision}};
    const cell=key(player.position.x,player.position.z),container=storageContainers[cell];
    if(!container)return{world,result:{accepted:false,code:"NO_CONTAINER",revision:world.revision}};
    if(container.ownerId!==playerId)return{world,result:{accepted:false,code:"NOT_CONTAINER_OWNER",revision:world.revision}};
    const boxInventory=normalizePlayerInventory(container.inventory);
    if(action.type==="deposit_item"){
      if(nextPlayer.inventory[action.item]<action.amount)return{world,result:{accepted:false,code:"INSUFFICIENT_RESOURCES",revision:world.revision}};
      const used=Object.values(boxInventory).reduce((a,b)=>a+b,0);
      if(used+action.amount>container.capacity)return{world,result:{accepted:false,code:"CONTAINER_FULL",revision:world.revision}};
      nextPlayer.inventory[action.item]-=action.amount;boxInventory[action.item]+=action.amount;
    }else{
      if(boxInventory[action.item]<action.amount)return{world,result:{accepted:false,code:"CONTAINER_EMPTY",revision:world.revision}};
      if(nextPlayer.inventory[action.item]+action.amount>99999)return{world,result:{accepted:false,code:"INVENTORY_LIMIT",revision:world.revision}};
      boxInventory[action.item]-=action.amount;nextPlayer.inventory[action.item]+=action.amount;
    }
    storageContainers={...storageContainers,[cell]:{...container,inventory:boxInventory}};event=action.type==="deposit_item"?"storage.item_deposited":"storage.item_withdrawn";
  }else if(action.type==="use_bandage"){
    if(nextPlayer.inventory.bandages<1)return{world,result:{accepted:false,code:"INSUFFICIENT_RESOURCES",revision:world.revision}};
    if(nextPlayer.health>=100)return{world,result:{accepted:false,code:"INVALID_ACTION",revision:world.revision}};
    nextPlayer.inventory.bandages--;nextPlayer.health=Math.min(100,nextPlayer.health+35);Object.assign(nextPlayer,addExperience(nextPlayer,3));event="player.healed";
  }else if(action.type==="use_campfire"){
    const cell=key(player.position.x,player.position.z),fire=structures[cell];
    if(!fire||fire.kind!=="campfire")return{world,result:{accepted:false,code:"NO_CONTAINER",revision:world.revision}};
    if(nextPlayer.inventory.wood<1)return{world,result:{accepted:false,code:"INSUFFICIENT_RESOURCES",revision:world.revision}};
    if(nextPlayer.health>=100)return{world,result:{accepted:false,code:"INVALID_ACTION",revision:world.revision}};
    nextPlayer.inventory.wood--;nextPlayer.health=Math.min(100,nextPlayer.health+20);Object.assign(nextPlayer,addExperience(nextPlayer,2));event="campfire.warmed";
  }else if(action.type==="rest_at_shelter"){
    const cell=key(player.position.x,player.position.z),shelter=structures[cell];
    if(!shelter||shelter.kind!=="shelter")return{world,result:{accepted:false,code:"NO_CONTAINER",revision:world.revision}};
    if(nextPlayer.health>=100&&nextPlayer.hunger>=100&&nextPlayer.thirst>=100)return{world,result:{accepted:false,code:"INVALID_ACTION",revision:world.revision}};
    nextPlayer.health=Math.min(100,nextPlayer.health+25);nextPlayer.hunger=Math.max(0,nextPlayer.hunger-8);nextPlayer.thirst=Math.max(0,nextPlayer.thirst-8);nextPlayer.lastSurvivalTick=serverTick;nextPlayer.hungerTickRemainder=0;nextPlayer.thirstTickRemainder=0;Object.assign(nextPlayer,addExperience(nextPlayer,4));event="shelter.rested";
  }
  const nextWorld:SimulationWorld={...world,tick:Math.max(world.tick,serverTick),revision:world.revision+1,players:{...world.players,[playerId]:nextPlayer},resources,structures,storageContainers,waterSources,droppedBags};
  return{world:nextWorld,result:{accepted:true,revision:nextWorld.revision,player:nextPlayer,event}};
}
