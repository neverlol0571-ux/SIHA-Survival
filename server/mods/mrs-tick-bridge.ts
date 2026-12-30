import type { SimulationWorld } from "../../src/game/simulation.js";
import type { MRSInstalledMod } from "../../src/mods/mrs-runtime-contract.js";
import { validateMRSWorldCommand, type MRSValidatedCommand } from "./mrs-command-gateway.js";
import { applyMRSBatchesAtTick, type MRSExtendedWorld, type MRSModBatchResult } from "./mrs-simulation-adapter.js";
import type { MRSWasmtimeRuntime } from "./mrs-wasmtime-runtime.js";

export type MRSTickModResult =
  | { modId: string; accepted: true; commands: number }
  | { modId: string; accepted: false; reason: string };

export type MRSTickTransactionResult = {
  world: MRSExtendedWorld;
  results: MRSTickModResult[];
  appliedCommands: number;
};

/**
 * Executes each active mod for one authoritative tick, validates every emitted
 * command against both the manifest request and owner grant, stages complete
 * per-mod batches, applies them atomically, and persists the resulting world
 * before returning it to the caller. The caller must broadcast only afterwards.
 */
export async function executeMRSTickTransaction(input: {
  runtime: MRSWasmtimeRuntime;
  lobbyId: string;
  tick: number;
  world: SimulationWorld;
  activeMods: MRSInstalledMod[];
  persistWorld: (world: SimulationWorld) => Promise<void>;
  maxCommandsPerMod?: number;
  maxMetadataKeys?: number;
  maxStringBytes?: number;
}): Promise<MRSTickTransactionResult> {
  if (!Number.isSafeInteger(input.tick) || input.tick < 0 ||
      input.world.worldId !== "lobby-" + input.lobbyId ||
      !Number.isSafeInteger(input.world.width) || !Number.isSafeInteger(input.world.depth)) {
    throw new Error("Invalid authoritative world or MRS tick context.");
  }

  const mods = new Map(input.activeMods.filter(mod => mod.enabled).map(mod => [mod.descriptor.id, mod]));
  const dispatches = await input.runtime.dispatchTick(input.lobbyId, {
    tick: input.tick,
    world: {
      world_id: input.world.worldId,
      revision: input.world.revision,
      width: input.world.width,
      depth: input.world.depth,
      players: input.world.players,
      resources: input.world.resources,
      structures: input.world.structures,
    },
  });

  const batches: MRSValidatedCommand[][] = [];
  const results: MRSTickModResult[] = [];
  const maxCommands = input.maxCommandsPerMod ?? 256;
  const maxMetadataKeys = input.maxMetadataKeys ?? 32;
  const maxStringBytes = input.maxStringBytes ?? 256;

  for (const dispatch of dispatches) {
    const mod = mods.get(dispatch.modId);
    if (!mod) {
      results.push({ modId: dispatch.modId, accepted: false, reason: "Mod is not in the active approved set." });
      continue;
    }
    if (!dispatch.ok) {
      results.push({ modId: dispatch.modId, accepted: false, reason: dispatch.error });
      continue;
    }
    const output = dispatch.output;
    if (output === null || typeof output !== "object" || Array.isArray(output)) {
      results.push({ modId: dispatch.modId, accepted: false, reason: "Guest output must be a JSON object." });
      continue;
    }
    const rawCommands = (output as Record<string, unknown>).commands ?? [];
    if (!Array.isArray(rawCommands) || rawCommands.length > maxCommands) {
      results.push({ modId: dispatch.modId, accepted: false, reason: "Command batch exceeds the per-mod limit." });
      continue;
    }

    const batch: MRSValidatedCommand[] = [];
    let rejection: string | null = null;
    for (let sequence = 0; sequence < rawCommands.length; sequence++) {
      const checked = validateMRSWorldCommand(rawCommands[sequence], {
        tick: input.tick,
        worldWidth: input.world.width,
        worldDepth: input.world.depth,
        mod,
        maxCommands,
        maxMetadataKeys,
        maxStringBytes,
      }, sequence);
      if (!checked.accepted) {
        rejection = checked.code;
        break;
      }
      batch.push(checked.value);
    }
    if (rejection) {
      results.push({ modId: dispatch.modId, accepted: false, reason: rejection });
      continue;
    }
    if (batch.length > 0) batches.push(batch);
    results.push({ modId: dispatch.modId, accepted: true, commands: batch.length });
  }

  const applied = applyMRSBatchesAtTick(input.world, batches, input.tick);
  const rejectedBySimulation = new Map(
    applied.results.filter((item): item is Extract<MRSModBatchResult, { accepted: false }> => !item.accepted)
      .map(item => [item.modId, item.code]),
  );
  const finalResults = results.map(result => {
    const reason = rejectedBySimulation.get(result.modId);
    return reason ? { modId: result.modId, accepted: false as const, reason } : result;
  });

  if (applied.world.revision !== input.world.revision) {
    // Persistence is part of the transaction boundary: no caller should
    // broadcast or acknowledge these commands until this promise succeeds.
    await input.persistWorld(applied.world);
  }

  return {
    world: applied.world,
    results: finalResults,
    appliedCommands: applied.results.reduce((sum, item) => sum + (item.accepted ? item.applied : 0), 0),
  };
}
