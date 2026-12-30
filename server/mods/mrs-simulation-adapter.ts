import type { SimulationWorld } from "../../src/game/simulation";
import { orderMRSCommandBatch, type MRSValidatedCommand } from "./mrs-command-gateway";

export type MRSSimulationObject = {
  id: string;
  kind: "tree" | "rock" | "berry_bush" | "poi";
  x: number;
  z: number;
  ownerModId: string;
  metadata: Record<string, string | number | boolean>;
};

export type MRSRuleValue = {
  value: number | boolean | string;
  ownerModId: string;
};

export type MRSExtendedWorld = SimulationWorld & {
  mrsObjects: Record<string, MRSSimulationObject>;
  mrsRuleOverrides: Record<string, MRSRuleValue>;
};

export type MRSModBatchResult =
  | { modId: string; accepted: true; world: MRSExtendedWorld; revision: number; applied: number }
  | { modId: string; accepted: false; world: MRSExtendedWorld; code: "WRONG_TICK" | "DUPLICATE_OBJECT" | "OBJECT_NOT_OWNED" | "INVALID_STATE" };

function asExtendedWorld(world: SimulationWorld): MRSExtendedWorld {
  const value = world as SimulationWorld & Partial<Pick<MRSExtendedWorld, "mrsObjects" | "mrsRuleOverrides">>;
  return {
    ...world,
    mrsObjects: value.mrsObjects ?? {},
    mrsRuleOverrides: value.mrsRuleOverrides ?? {},
  };
}

/**
 * Apply one mod's already capability-checked batch atomically.
 * A rejected batch returns the exact input world (no partial changes).
 * The caller persists each accepted revision before broadcasting it.
 */
export function applyMRSModBatchAtTick(
  inputWorld: SimulationWorld,
  commands: MRSValidatedCommand[],
  expectedTick: number,
): MRSModBatchResult {
  const world = asExtendedWorld(inputWorld);
  const modId = commands[0]?.modId ?? "unknown";
  if (!Number.isSafeInteger(expectedTick) || expectedTick < 0 ||
      commands.some(item => item.tick !== expectedTick || item.modId !== modId)) {
    return { modId, accepted: false, world, code: "WRONG_TICK" };
  }

  const ordered = orderMRSCommandBatch(commands);
  const objects = { ...world.mrsObjects };
  const overrides = { ...world.mrsRuleOverrides };

  for (const item of ordered) {
    const command = item.command;
    if (command.type === "world.object.spawn") {
      if (objects[command.objectId] || world.resources[command.x + "," + command.z]?.remaining > 0 ||
          world.structures[command.x + "," + command.z]) {
        return { modId, accepted: false, world, code: "DUPLICATE_OBJECT" };
      }
      objects[command.objectId] = {
        id: command.objectId,
        kind: command.kind,
        x: command.x,
        z: command.z,
        ownerModId: modId,
        metadata: { ...(command.metadata ?? {}) },
      };
    } else if (command.type === "world.object.remove") {
      const existing = objects[command.objectId];
      if (!existing || existing.ownerModId !== modId) {
        return { modId, accepted: false, world, code: "OBJECT_NOT_OWNED" };
      }
      delete objects[command.objectId];
    } else if (command.type === "rules.override") {
      overrides[command.key] = { value: command.value, ownerModId: modId };
    } else {
      return { modId, accepted: false, world, code: "INVALID_STATE" };
    }
  }

  const nextWorld: MRSExtendedWorld = {
    ...world,
    tick: Math.max(world.tick, expectedTick),
    revision: world.revision + 1,
    mrsObjects: objects,
    mrsRuleOverrides: overrides,
  };
  return { modId, accepted: true, world: nextWorld, revision: nextWorld.revision, applied: ordered.length };
}

/**
 * Apply independent mod batches in deterministic load order.
 * Each mod is atomic; a rejected mod cannot partially mutate the result.
 * This function is synchronous and must be called only while the server owns
 * the lobby mutation queue / authoritative tick boundary.
 */
export function applyMRSBatchesAtTick(
  inputWorld: SimulationWorld,
  batches: MRSValidatedCommand[][],
  expectedTick: number,
): { world: MRSExtendedWorld; results: MRSModBatchResult[] } {
  const grouped = [...batches].sort((a, b) =>
    (a[0]?.modId ?? "").localeCompare(b[0]?.modId ?? ""));
  let world = asExtendedWorld(inputWorld);
  const results: MRSModBatchResult[] = [];

  for (const batch of grouped) {
    const result = applyMRSModBatchAtTick(world, batch, expectedTick);
    results.push(result);
    if (result.accepted) world = result.world;
  }
  return { world, results };
}
