import type { MRSCapability, MRSInstalledMod } from "../../src/mods/mrs-runtime-contract";

export type MRSWorldCommand =
  | { type: "world.object.spawn"; objectId: string; kind: "tree" | "rock" | "berry_bush" | "poi"; x: number; z: number; metadata?: Record<string, string | number | boolean> }
  | { type: "world.object.remove"; objectId: string }
  | { type: "rules.override"; key: string; value: number | boolean | string };

export type MRSCommandContext = {
  tick: number;
  worldWidth: number;
  worldDepth: number;
  mod: MRSInstalledMod;
  maxCommands: number;
  maxMetadataKeys: number;
  maxStringBytes: number;
};

export type MRSCommandRejection =
  | "INVALID_COMMAND"
  | "CAPABILITY_DENIED"
  | "OUT_OF_BOUNDS"
  | "BUDGET_EXCEEDED"
  | "INVALID_VALUE";

export type MRSValidatedCommand = {
  modId: string;
  tick: number;
  sequence: number;
  command: MRSWorldCommand;
};

const encoder = new TextEncoder();
const RULE_CAPABILITY: Record<string, MRSCapability> = {
  "economy.": "rules.override.economy",
  "survival.": "rules.override.survival",
  "combat.": "rules.override.combat",
  "building.": "rules.override.building",
  "progression.": "rules.override.progression",
  "wipe.": "rules.override.wipe",
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasCapability(mod: MRSInstalledMod, capability: MRSCapability): boolean {
  return mod.enabled &&
    mod.descriptor.requestedCapabilities.includes(capability) &&
    mod.ownerGrant.capabilities.includes(capability);
}

function validId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9._:-]{2,95}$/.test(value);
}

/**
 * Validate one guest command. This function never mutates the world.
 * The caller must stage the returned commands and commit the complete,
 * sorted batch only at the authoritative simulation tick boundary.
 */
export function validateMRSWorldCommand(
  input: unknown,
  context: MRSCommandContext,
  sequence: number,
): { accepted: true; value: MRSValidatedCommand } | { accepted: false; code: MRSCommandRejection } {
  if (!record(input) || !Number.isSafeInteger(context.tick) || context.tick < 0 ||
      !Number.isSafeInteger(sequence) || sequence < 0 ||
      !Number.isSafeInteger(context.maxCommands) || context.maxCommands < 1 ||
      !Number.isSafeInteger(context.worldWidth) || context.worldWidth < 1 ||
      !Number.isSafeInteger(context.worldDepth) || context.worldDepth < 1) {
    return { accepted: false, code: "INVALID_COMMAND" };
  }

  let required: MRSCapability;
  let command: MRSWorldCommand;

  if (input.type === "world.object.spawn") {
    if (!hasCapability(context.mod, "world.generate") ||
        !validId(input.objectId) ||
        !["tree", "rock", "berry_bush", "poi"].includes(String(input.kind)) ||
        !Number.isSafeInteger(input.x) || !Number.isSafeInteger(input.z)) {
      return { accepted: false, code: hasCapability(context.mod, "world.generate") ? "INVALID_COMMAND" : "CAPABILITY_DENIED" };
    }
    if ((input.x as number) < 0 || (input.z as number) < 0 ||
        (input.x as number) >= context.worldWidth || (input.z as number) >= context.worldDepth) {
      return { accepted: false, code: "OUT_OF_BOUNDS" };
    }
    if (input.metadata !== undefined) {
      if (!record(input.metadata) || Object.keys(input.metadata).length > context.maxMetadataKeys) {
        return { accepted: false, code: "BUDGET_EXCEEDED" };
      }
      for (const [key, value] of Object.entries(input.metadata)) {
        if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(key) ||
            !(typeof value === "string" || typeof value === "number" || typeof value === "boolean") ||
            (typeof value === "number" && !Number.isFinite(value)) ||
            (typeof value === "string" && encoder.encode(value).byteLength > context.maxStringBytes)) {
          return { accepted: false, code: "INVALID_VALUE" };
        }
      }
    }
    required = "world.generate";
    command = {
      type: "world.object.spawn",
      objectId: input.objectId,
      kind: input.kind as "tree" | "rock" | "berry_bush" | "poi",
      x: input.x as number,
      z: input.z as number,
      ...(input.metadata === undefined ? {} : { metadata: input.metadata as Record<string, string | number | boolean> }),
    };
  } else if (input.type === "world.object.remove") {
    if (!hasCapability(context.mod, "world.replace") || !validId(input.objectId)) {
      return { accepted: false, code: hasCapability(context.mod, "world.replace") ? "INVALID_COMMAND" : "CAPABILITY_DENIED" };
    }
    required = "world.replace";
    command = { type: "world.object.remove", objectId: input.objectId };
  } else if (input.type === "rules.override") {
    if (typeof input.key !== "string" || input.key.length > 128 ||
        !/^(economy|survival|combat|building|progression|wipe)\.[a-z0-9_.-]+$/.test(input.key)) {
      return { accepted: false, code: "INVALID_COMMAND" };
    }
    const prefix = input.key.split(".")[0] + ".";
    required = RULE_CAPABILITY[prefix];
    if (!required || !hasCapability(context.mod, required)) return { accepted: false, code: "CAPABILITY_DENIED" };
    if (!(typeof input.value === "string" || typeof input.value === "number" || typeof input.value === "boolean") ||
        (typeof input.value === "number" && !Number.isFinite(input.value)) ||
        (typeof input.value === "string" && encoder.encode(input.value).byteLength > context.maxStringBytes)) {
      return { accepted: false, code: "INVALID_VALUE" };
    }
    command = { type: "rules.override", key: input.key, value: input.value };
  } else {
    return { accepted: false, code: "INVALID_COMMAND" };
  }

  return { accepted: true, value: { modId: context.mod.descriptor.id, tick: context.tick, sequence, command } };
}

/** Stable ordering independent of worker response arrival order. */
export function orderMRSCommandBatch(commands: MRSValidatedCommand[]): MRSValidatedCommand[] {
  return [...commands].sort((a, b) =>
    a.modId.localeCompare(b.modId) || a.sequence - b.sequence);
}

/** Reject the entire mod batch if it exceeds its per-tick command budget. */
export function validateMRSCommandBatch(
  commands: MRSValidatedCommand[],
  maxCommands: number,
): { accepted: true; commands: MRSValidatedCommand[] } | { accepted: false; code: "BUDGET_EXCEEDED" | "INVALID_COMMAND" } {
  if (!Number.isSafeInteger(maxCommands) || maxCommands < 1 || commands.length > maxCommands) {
    return { accepted: false, code: "BUDGET_EXCEEDED" };
  }
  const first = commands[0];
  if (commands.some((item, index) =>
    !item || item.tick !== first?.tick || item.modId !== first?.modId ||
    !Number.isSafeInteger(item.sequence) || item.sequence < 0 ||
    (index > 0 && commands[index - 1].sequence >= item.sequence))) {
    return { accepted: false, code: "INVALID_COMMAND" };
  }
  return { accepted: true, commands: orderMRSCommandBatch(commands) };
}
