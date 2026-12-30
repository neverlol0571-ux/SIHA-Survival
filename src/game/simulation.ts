import type { WorldPoint } from "./world";

export type ResourceKind = "wood" | "stone" | "berries";
export type PlayerInventory = Record<ResourceKind, number>;
export type PlayerState = {
  playerId: string; position: WorldPoint; inventory: PlayerInventory; shelters: number;
  health: number; hunger: number; thirst: number; alive: boolean; deaths: number;
  respawnAtTick: number | null; lastActionTick: number; lastSurvivalTick: number;
  hungerTickRemainder: number; thirstTickRemainder: number; healthTickRemainder: number;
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
  | { type: "harvest" | "eat_berries" | "build_shelter" | "build_campfire" | "loot_bag" | "respawn" };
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
    const kind: ResourceKind | null = roll > .965 ? "wood" : roll > .94 ? "stone" : roll > .91 ? "berries" : null;
    if (kind) resources[key(x,z)] = { id: "res-" + key(x,z), kind, x, z, remaining: kind === "wood" ? 3 : 2 };
  }
  return { worldId, seed, width:w, depth:d, tick:0, revision:0, resourceMultiplier:normalizeResourceMultiplier(resourceMultiplier), players:{}, resources, structures:{}, droppedBags:{} };
}
export function addPlayer(world: SimulationWorld, playerId: string): SimulationWorld {
  if (!playerId || playerId.length > 128) throw new Error("Invalid player id.");
  if (world.players[playerId]) return world;
  const players = { ...world.players, [playerId]: {
    playerId, position:{x:Math.floor(world.width/2),y:0,z:Math.floor(world.depth/2)},
    inventory:{wood:0,stone:0,berries:0}, shelters:0, health:100,hunger:100,thirst:100,
    alive:true,deaths:0,respawnAtTick:null,lastActionTick:-100,lastSurvivalTick:world.tick,
    hungerTickRemainder:0,thirstTickRemainder:0,healthTickRemainder:0,
  }};
  return {...world,players,revision:world.revision+1};
}
function dropInventory(world: SimulationWorld, player: PlayerState, tick: number): {player:PlayerState;bags:Record<string,DroppedBag>} {
  const hasItems = Object.values(player.inventory).some(v => v > 0);
  if (!hasItems) return {player,bags:world.droppedBags};
  const id = "bag-" + player.playerId + "-" + tick + "-" + world.revision;
  const bag: DroppedBag = {id,x:player.position.x,z:player.position.z,ownerId:player.playerId,inventory:{...player.inventory},createdTick:tick};
  return {player:{...player,inventory:{wood:0,stone:0,berries:0}},bags:{...world.droppedBags,[id]:bag}};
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
    const starving=hunger===0||thirst===0;
    const healthTicks=starving?(current.healthTickRemainder??0)+elapsed:0;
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
  if(!action||typeof action!=="object"||!["move","harvest","eat_berries","build_shelter","build_campfire","loot_bag","respawn"].includes(action.type))
    return{world,result:{accepted:false,code:"INVALID_ACTION",revision:world.revision}};
  if(action.type==="respawn"){
    if(player.alive)return{world,result:{accepted:false,code:"PLAYER_ALIVE",revision:world.revision}};
    if(player.respawnAtTick!==null&&serverTick<player.respawnAtTick)return{world,result:{accepted:false,code:"RESPAWN_NOT_READY",revision:world.revision}};
    const next:PlayerState={...player,position:{x:Math.floor(world.width/2),y:0,z:Math.floor(world.depth/2)},health:100,hunger:75,thirst:75,alive:true,respawnAtTick:null,lastActionTick:serverTick,lastSurvivalTick:serverTick,hungerTickRemainder:0,thirstTickRemainder:0,healthTickRemainder:0};
    const nextWorld={...world,tick:Math.max(world.tick,serverTick),revision:world.revision+1,players:{...world.players,[playerId]:next}};
    return{world:nextWorld,result:{accepted:true,revision:nextWorld.revision,player:next,event:"player.respawned"}};
  }
  if(!player.alive)return{world,result:{accepted:false,code:"PLAYER_DEAD",revision:world.revision}};
  const cooldown=action.type==="move"?2:5;
  if(!Number.isInteger(serverTick)||serverTick-player.lastActionTick<cooldown)return{world,result:{accepted:false,code:"COOLDOWN",revision:world.revision}};
  let nextPlayer:PlayerState={...player,position:{...player.position},inventory:{...player.inventory},lastActionTick:serverTick};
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
    nextPlayer.inventory[node.kind]+=world.resourceMultiplier;event="resource.harvested";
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
    event=kind==="shelter"?"structure.built":"structure.campfire_built";
  }else if(action.type==="loot_bag"){
    const bag=Object.values(droppedBags).find(item=>item.x===player.position.x&&item.z===player.position.z);
    if(!bag)return{world,result:{accepted:false,code:"NO_DROPPED_BAG",revision:world.revision}};
    for(const k of ["wood","stone","berries"] as const)if(nextPlayer.inventory[k]+bag.inventory[k]>99999)return{world,result:{accepted:false,code:"INVENTORY_LIMIT",revision:world.revision}};
    for(const k of ["wood","stone","berries"] as const)nextPlayer.inventory[k]+=bag.inventory[k];
    droppedBags={...droppedBags};delete droppedBags[bag.id];event="inventory.loot_collected";
  }
  const nextWorld:SimulationWorld={...world,tick:Math.max(world.tick,serverTick),revision:world.revision+1,players:{...world.players,[playerId]:nextPlayer},resources,structures,droppedBags};
  return{world:nextWorld,result:{accepted:true,revision:nextWorld.revision,player:nextPlayer,event}};
}
