/** Canonical server configuration. Validated by trusted server code; clients only submit owner intents. */
import { createSimulationWorld, type SimulationWorld } from "./simulation";

export type ServerVisibility = "public" | "unlisted" | "private";
export type PvpMode = "enabled" | "disabled" | "safe-zones";
export type WipeMode = "map-and-player" | "map-only" | "player-only" | "never";

export type ServerConfig = {
  schemaVersion: 1;
  name: string;
  description: string;
  visibility: ServerVisibility;
  maxPlayers: number;
  map: { sectorsX: number; sectorsZ: number; seed: number; biomeDensity: number; resourceDensity: number; monuments: boolean; proceduralGeneration: boolean };
  economy: { resourceMultiplier: number; componentMultiplier: number; scrapMultiplier: number; recyclerMultiplier: number; craftingCostMultiplier: number; buildingCostMultiplier: number; gatherRespawnMultiplier: number };
  survival: { hungerEnabled: boolean; thirstEnabled: boolean; temperatureEnabled: boolean; dayLengthMinutes: number; nightLengthMinutes: number; playerDamageMultiplier: number; environmentDamageMultiplier: number; regenerationMultiplier: number };
  combat: { pvp: PvpMode; npcEnabled: boolean; animalEnabled: boolean; fallDamage: boolean; friendlyFire: boolean; raidDamageMultiplier: number };
  building: { decayEnabled: boolean; decayMultiplier: number; upkeepEnabled: boolean; stabilityEnabled: boolean; repairCostMultiplier: number; buildingPrivilegeRadius: number };
  teams: { maxTeamSize: number; friendlyFire: boolean; teamMarkers: boolean };
  progression: { keepInventoryOnDeath: boolean; blueprintProgression: boolean; researchCostMultiplier: number; experienceMultiplier: number };
  schedule: { wipeMode: WipeMode; wipeEveryDays: number; wipeHourUtc: number; restartEveryHours: number; backupEveryMinutes: number; saveIntervalSeconds: number };
  access: { passwordProtected: boolean; allowNewPlayers: boolean; allowSpectators: boolean; whitelistEnabled: boolean };
  mods: { enabled: boolean; allowlistedOnly: boolean; requireClientPackages: boolean; allowWorldOverrides: boolean; allowRuleOverrides: boolean };
};

export const DEFAULT_SERVER_CONFIG: ServerConfig = {
  schemaVersion: 1, name: "Новый сервер SIHA", description: "", visibility: "public", maxPlayers: 8,
  map: { sectorsX: 3, sectorsZ: 3, seed: 0, biomeDensity: 100, resourceDensity: 100, monuments: true, proceduralGeneration: true },
  economy: { resourceMultiplier: 1, componentMultiplier: 1, scrapMultiplier: 1, recyclerMultiplier: 1, craftingCostMultiplier: 1, buildingCostMultiplier: 1, gatherRespawnMultiplier: 1 },
  survival: { hungerEnabled: true, thirstEnabled: true, temperatureEnabled: true, dayLengthMinutes: 45, nightLengthMinutes: 15, playerDamageMultiplier: 1, environmentDamageMultiplier: 1, regenerationMultiplier: 1 },
  combat: { pvp: "enabled", npcEnabled: true, animalEnabled: true, fallDamage: true, friendlyFire: false, raidDamageMultiplier: 1 },
  building: { decayEnabled: true, decayMultiplier: 1, upkeepEnabled: true, stabilityEnabled: true, repairCostMultiplier: 1, buildingPrivilegeRadius: 30 },
  teams: { maxTeamSize: 4, friendlyFire: false, teamMarkers: true },
  progression: { keepInventoryOnDeath: false, blueprintProgression: true, researchCostMultiplier: 1, experienceMultiplier: 1 },
  schedule: { wipeMode: "map-and-player", wipeEveryDays: 30, wipeHourUtc: 4, restartEveryHours: 0, backupEveryMinutes: 15, saveIntervalSeconds: 30 },
  access: { passwordProtected: false, allowNewPlayers: true, allowSpectators: true, whitelistEnabled: false },
  mods: { enabled: true, allowlistedOnly: true, requireClientPackages: true, allowWorldOverrides: true, allowRuleOverrides: true },
};

const intIn = (n: unknown, min: number, max: number): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= max;
const numberIn = (n: unknown, min: number, max: number): n is number => typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
const bool = (v: unknown): v is boolean => typeof v === "boolean";
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Reject malformed settings instead of silently accepting client-controlled values. */
export function validateServerConfig(value: unknown): value is ServerConfig {
  if (!record(value) || value.schemaVersion !== 1 || typeof value.name !== "string" || value.name.trim().length < 1 || value.name.length > 48 || typeof value.description !== "string" || value.description.length > 500) return false;
  if (!["public", "unlisted", "private"].includes(String(value.visibility)) || !intIn(value.maxPlayers, 2, 32)) return false;
  if (![value.map,value.economy,value.survival,value.combat,value.building,value.teams,value.progression,value.schedule,value.access,value.mods].every(record)) return false;
  const map = value.map as Record<string, unknown>, economy = value.economy as Record<string, unknown>, survival = value.survival as Record<string, unknown>, combat = value.combat as Record<string, unknown>, building = value.building as Record<string, unknown>, teams = value.teams as Record<string, unknown>, progression = value.progression as Record<string, unknown>, schedule = value.schedule as Record<string, unknown>, access = value.access as Record<string, unknown>, mods = value.mods as Record<string, unknown>;
  if (!intIn(map.sectorsX,3,12) || !intIn(map.sectorsZ,3,12) || !intIn(map.seed,0,2_147_483_647) || !numberIn(map.biomeDensity,0,300) || !numberIn(map.resourceDensity,0,300) || !bool(map.monuments) || !bool(map.proceduralGeneration)) return false;
  for (const k of ["resourceMultiplier","componentMultiplier","scrapMultiplier","recyclerMultiplier","craftingCostMultiplier","buildingCostMultiplier","gatherRespawnMultiplier"]) if (!intIn(economy[k],1,100)) return false;
  for (const k of ["hungerEnabled","thirstEnabled","temperatureEnabled"]) if (!bool(survival[k])) return false;
  if (!intIn(survival.dayLengthMinutes,5,240) || !intIn(survival.nightLengthMinutes,0,240) || !numberIn(survival.playerDamageMultiplier,0,10) || !numberIn(survival.environmentDamageMultiplier,0,10) || !numberIn(survival.regenerationMultiplier,0,10)) return false;
  if (!["enabled","disabled","safe-zones"].includes(String(combat.pvp)) || !["npcEnabled","animalEnabled","fallDamage","friendlyFire"].every(k=>bool(combat[k])) || !numberIn(combat.raidDamageMultiplier,0,10)) return false;
  if (!["decayEnabled","upkeepEnabled","stabilityEnabled"].every(k=>bool(building[k])) || !numberIn(building.decayMultiplier,0,10) || !numberIn(building.repairCostMultiplier,0,100) || !intIn(building.buildingPrivilegeRadius,5,100)) return false;
  if (!intIn(teams.maxTeamSize,1,20) || !bool(teams.friendlyFire) || !bool(teams.teamMarkers)) return false;
  if (!bool(progression.keepInventoryOnDeath) || !bool(progression.blueprintProgression) || !numberIn(progression.researchCostMultiplier,0,100) || !numberIn(progression.experienceMultiplier,0,100)) return false;
  if (!["map-and-player","map-only","player-only","never"].includes(String(schedule.wipeMode)) || !intIn(schedule.wipeEveryDays,1,120) || !intIn(schedule.wipeHourUtc,0,23) || !intIn(schedule.restartEveryHours,0,168) || !intIn(schedule.backupEveryMinutes,1,1440) || !intIn(schedule.saveIntervalSeconds,5,300)) return false;
  if (!["passwordProtected","allowNewPlayers","allowSpectators","whitelistEnabled"].every(k=>bool(access[k]))) return false;
  if (!["enabled","allowlistedOnly","requireClientPackages","allowWorldOverrides","allowRuleOverrides"].every(k=>bool(mods[k]))) return false;
  return true;
}


/** Sector dimensions are converted to deterministic world-grid dimensions.
 * One sector is 128 simulation cells on each axis. */
export const WORLD_CELLS_PER_SECTOR = 128;

export function createServerWorldDimensions(config: ServerConfig): { width:number; depth:number } {
  if (!validateServerConfig(config)) throw new Error("Invalid server configuration.");
  return { width: config.map.sectorsX * WORLD_CELLS_PER_SECTOR, depth: config.map.sectorsZ * WORLD_CELLS_PER_SECTOR };
}

export function effectiveGatherAmount(baseAmount:number, resourceMultiplier:number):number {
  if (!Number.isSafeInteger(baseAmount) || baseAmount < 0 || !intIn(resourceMultiplier,1,100)) throw new RangeError("Invalid gather amount or multiplier.");
  return Math.min(99_999, baseAmount * resourceMultiplier);
}

export function effectiveRecyclerOutput(baseAmount:number, recyclerMultiplier:number, componentMultiplier:number):number {
  if (!Number.isSafeInteger(baseAmount) || baseAmount < 0 || !intIn(recyclerMultiplier,1,100) || !intIn(componentMultiplier,1,100)) throw new RangeError("Invalid recycler inputs.");
  return Math.min(99_999, baseAmount * recyclerMultiplier * componentMultiplier);
}

export function canDamagePlayer(attackerId:string, targetId:string, config:ServerConfig, sameTeam:boolean):boolean {
  if (attackerId===targetId) return false;
  if (sameTeam && (!config.combat.friendlyFire || !config.teams.friendlyFire)) return false;
  return config.combat.pvp==="enabled";
}

export function isServerPlayerCapacityAvailable(currentPlayers:number, config:ServerConfig):boolean {
  return Number.isSafeInteger(currentPlayers) && currentPlayers >= 0 && currentPlayers < config.maxPlayers;
}


/** Creates a new authoritative world from validated owner settings. */
export function createConfiguredSimulationWorld(worldId:string, seed:number, config:ServerConfig):SimulationWorld {
  if (!validateServerConfig(config)) throw new Error("Invalid server configuration.");
  const dimensions=createServerWorldDimensions(config);
  const world=createSimulationWorld(worldId,seed,dimensions.width,dimensions.depth,config.economy.resourceMultiplier,config.economy.gatherRespawnMultiplier,config.economy.scrapMultiplier,config.economy.componentMultiplier,config.economy.recyclerMultiplier);
  return {...world,experienceMultiplier:config.progression.experienceMultiplier,craftingCostMultiplier:config.economy.craftingCostMultiplier,buildingCostMultiplier:config.economy.buildingCostMultiplier};
}

/** Compatibility bridge for lobbies created before full server configuration storage. */
export function configFromLegacyLobby(resourceMultiplier:unknown):ServerConfig {
  const multiplier=intIn(resourceMultiplier,1,100)?resourceMultiplier:1;
  return {...DEFAULT_SERVER_CONFIG,economy:{...DEFAULT_SERVER_CONFIG.economy,resourceMultiplier:multiplier}};
}


export type WorldClock = { day:number; phase:"day"|"night"; phaseProgress:number; cycleProgress:number; elapsedGameTicks:number };

/** Server tick is 100 ms. A configured game day consists of day + night durations. */
export function getWorldClock(serverTick:number, config:ServerConfig):WorldClock {
  if (!Number.isSafeInteger(serverTick) || serverTick < 0 || !validateServerConfig(config)) throw new RangeError("Invalid world clock input.");
  const dayTicks=config.survival.dayLengthMinutes*600;
  const nightTicks=config.survival.nightLengthMinutes*600;
  const cycleTicks=dayTicks+nightTicks;
  const cycleTick=serverTick%cycleTicks;
  const isDay=cycleTick<dayTicks;
  const phaseTicks=isDay?dayTicks:nightTicks;
  const phaseTick=isDay?cycleTick:cycleTick-dayTicks;
  return {
    day:Math.floor(serverTick/cycleTicks)+1,
    phase:isDay?"day":"night",
    phaseProgress:phaseTicks===0?1:phaseTick/phaseTicks,
    cycleProgress:cycleTick/cycleTicks,
    elapsedGameTicks:serverTick,
  };
}
