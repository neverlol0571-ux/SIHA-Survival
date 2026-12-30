import { createHash } from "node:crypto";
import type { MRSInstalledMod, MRSResolvedModSet } from "../../src/mods/mrs-runtime-contract.js";
import { resolveMRSModSet } from "../../src/mods/mrs-runtime-contract.js";
import type { MRSServerModState } from "../../src/mods/mrs-server-state.js";
import type { SimulationWorld } from "../../src/game/simulation.js";
import { createMRSBackup, type MRSBackupRef } from "./mrs-backup.js";

export type MRSPreparedRuntime = { opaqueId: string };
export type MRSActiveRuntime = { fingerprint: string; opaqueId: string };

/**
 * Implementations must use a real WASM engine with fuel, memory, syscall,
 * filesystem and network restrictions. The activation coordinator never
 * executes module bytes itself.
 */
export interface MRSRuntimeHost {
  getActive(lobbyId: string): Promise<MRSActiveRuntime | null>;
  prepare(input: {
    lobbyId: string;
    modSet: MRSResolvedModSet;
    storageRoot: string;
    limits: {
      memoryBytes: number;
      fuelPerTick: number;
      outputBytesPerTick: number;
      wallClockMsPerTick: number;
    };
  }): Promise<MRSPreparedRuntime>;
  activateAtSimulationBoundary(lobbyId: string, prepared: MRSPreparedRuntime): Promise<MRSActiveRuntime>;
  restorePrevious(lobbyId: string, previous: MRSActiveRuntime | null, previousMods: MRSInstalledMod[], storageRoot: string, pendingStateRevision: number): Promise<void>;
  discardPrepared(prepared: MRSPreparedRuntime): Promise<void>;
}

export interface MRSWorldMigrationHost {
  migrate(input: {
    lobbyId: string;
    fromSchemaVersion: number;
    toSchemaVersion: number;
    world: SimulationWorld;
    previousMods: MRSInstalledMod[];
    orderedMods: MRSInstalledMod[];
    changedWorldMods: MRSInstalledMod[];
    backup: MRSBackupRef;
    limits: { fuel: number; memoryBytes: number; wallClockMs: number };
  }): Promise<SimulationWorld>;
}

export interface MRSActivationStore {
  loadState(lobbyId: string): Promise<MRSServerModState>;
  loadWorld(lobbyId: string): Promise<SimulationWorld>;
  saveWorld(lobbyId: string, world: SimulationWorld): Promise<void>;
  /** Restores backup data as a NEWER world revision, never rewinding the DB revision. */
  restoreWorld(lobbyId: string, backupWorld: SimulationWorld, minimumNextRevision: number): Promise<void>;
  commitState(input: {
    lobbyId: string;
    expectedRevision: number;
    nextState: MRSServerModState;
    operation: "activate";
    packageId: string;
  }): Promise<boolean>;
}

export type MRSActivationResult = {
  state: MRSServerModState;
  activeRuntime: MRSActiveRuntime;
  backup: MRSBackupRef;
  migrated: boolean;
};

export class MRSActivationRollbackError extends Error {
  constructor(
    message: string,
    readonly originalError: unknown,
    readonly rollbackError: unknown,
    readonly backup: MRSBackupRef,
  ) {
    super(message);
    this.name = "MRSActivationRollbackError";
  }
}

function worldSensitive(mod: MRSInstalledMod): boolean {
  const world = mod.descriptor.world;
  return world.providesCustomGenerator || world.providesCustomMap ||
    world.providesPoi || mod.descriptor.overrides.length > 0;
}

function fingerprint(modSet: MRSResolvedModSet): string {
  return createHash("sha256").update("MRS-ACTIVE-SET-V2\n" + modSet.fingerprintInput, "utf8").digest("hex");
}

function validateWorld(world: SimulationWorld, lobbyId: string): void {
  if (!world || typeof world !== "object" || world.worldId !== "lobby-" + lobbyId ||
      !Number.isSafeInteger(world.revision) || world.revision < 0 ||
      !Number.isSafeInteger(world.width) || !Number.isSafeInteger(world.depth) ||
      !world.players || !world.resources || !world.structures) {
    throw new Error("MRS activation received an invalid authoritative world snapshot.");
  }
}

/**
 * Applies pending desired state as a recoverable transaction. Runtime and
 * migration adapters are mandatory; missing adapters fail closed.
 */
export async function activatePendingMRSSet(input: {
  lobbyId: string;
  storageRoot: string;
  store: MRSActivationStore;
  runtime: MRSRuntimeHost;
  migrationHost?: MRSWorldMigrationHost;
  now?: Date;
}): Promise<MRSActivationResult> {
  const state = await input.store.loadState(input.lobbyId);
  if (!state.pendingRestart) throw new Error("No pending MRS activation exists.");
  const resolution = resolveMRSModSet(state.installed);
  if (!resolution.result) {
    throw new Error("Pending MRS set is invalid: " + resolution.errors.map(error => error.code + ":" + error.modId).join(", "));
  }
  const oldWorld = await input.store.loadWorld(input.lobbyId);
  validateWorld(oldWorld, input.lobbyId);
  const previousRuntime = await input.runtime.getActive(input.lobbyId);
  const backup = await createMRSBackup({
    storageRoot: input.storageRoot,
    lobbyId: input.lobbyId,
    state,
    world: oldWorld,
    now: input.now,
  });
  const expectedFingerprint = fingerprint(resolution.result);
  let prepared: MRSPreparedRuntime | null = null;
  let runtimeChanged = false;
  let worldChanged = false;

  try {
    let candidateWorld = oldWorld;
    const previousById = new Map(state.activeInstalled.map(mod => [mod.descriptor.id, mod]));
    const desiredById = new Map(resolution.result.ordered.map(mod => [mod.descriptor.id, mod]));
    const changedWorldIds = new Set([...state.activeInstalled, ...resolution.result.ordered]
      .filter(mod => {
        if (!worldSensitive(mod)) return false;
        const previous = previousById.get(mod.descriptor.id);
        const desired = desiredById.get(mod.descriptor.id);
        return !previous || !desired || previous.archiveHash !== desired.archiveHash;
      })
      .map(mod => mod.descriptor.id));
    // For upgrades/additions use the new descriptor's migration; for removals
    // use the last active descriptor so its reverse/removal migration is known.
    const changedWorldMods = [...changedWorldIds]
      .map(id => desiredById.get(id) ?? previousById.get(id)!)
      .filter(Boolean);
    if (changedWorldMods.length) {
      if (!input.migrationHost) throw new Error("A bounded MRS migration host is required; activation was stopped safely.");
      for (const mod of changedWorldMods) {
        if (!mod.descriptor.world.migrationId) {
          throw new Error("Mod " + mod.descriptor.id + " changes world data but declares no migration.");
        }
      }
      const targetSchema = state.worldSchemaVersion + 1;
      candidateWorld = await input.migrationHost.migrate({
        lobbyId: input.lobbyId,
        fromSchemaVersion: state.worldSchemaVersion,
        toSchemaVersion: targetSchema,
        world: oldWorld,
        previousMods: state.activeInstalled,
        orderedMods: resolution.result.ordered,
        changedWorldMods,
        backup,
        limits: { fuel: 2_000_000, memoryBytes: 128 * 1024 * 1024, wallClockMs: 20_000 },
      });
      validateWorld(candidateWorld, input.lobbyId);
      if (candidateWorld.revision <= oldWorld.revision) {
        throw new Error("MRS migration must return a world with a strictly newer revision.");
      }
      await input.store.saveWorld(input.lobbyId, candidateWorld);
      worldChanged = true;
    }

    prepared = await input.runtime.prepare({
      lobbyId: input.lobbyId,
      modSet: resolution.result,
      storageRoot: input.storageRoot,
      limits: {
        memoryBytes: 128 * 1024 * 1024,
        fuelPerTick: 2_000_000,
        outputBytesPerTick: 2 * 1024 * 1024,
        wallClockMsPerTick: 20,
      },
    });
    runtimeChanged = true;
    const activeRuntime = await input.runtime.activateAtSimulationBoundary(input.lobbyId, prepared);
    if (activeRuntime.fingerprint !== expectedFingerprint) {
      throw new Error("Runtime activated a mod set whose fingerprint does not match the validated set.");
    }

    const nextState: MRSServerModState = {
      ...state,
      revision: state.revision + 1,
      activeSetFingerprint: ("sha256:" + expectedFingerprint) as MRSServerModState["activeSetFingerprint"],
      activeInstalled: resolution.result.ordered,
      worldSchemaVersion: changedWorldMods.length ? state.worldSchemaVersion + 1 : state.worldSchemaVersion,
      pendingRestart: false,
      lastChangedAt: (input.now ?? new Date()).toISOString(),
    };
    const primaryPackage = resolution.result.ordered[0]?.descriptor.id ?? "mrs-core";
    const committed = await input.store.commitState({
      lobbyId: input.lobbyId,
      expectedRevision: state.revision,
      nextState,
      operation: "activate",
      packageId: primaryPackage,
    });
    if (!committed) throw new Error("MRS state revision changed during activation; activation cannot be committed.");
    return { state: nextState, activeRuntime, backup, migrated: worldChanged };
  } catch (originalError) {
    // A database timeout can happen after the transaction committed. Never
    // roll back runtime/world until the durable state has been reconciled.
    let durableState: MRSServerModState;
    try {
      durableState = await input.store.loadState(input.lobbyId);
    } catch (reconcileError) {
      throw new MRSActivationRollbackError(
        "MRS activation outcome is unknown because durable state could not be read. Do not retry or roll back automatically; stop this lobby and reconcile from the preserved backup.",
        originalError,
        reconcileError,
        backup,
      );
    }

    const durableFingerprint = durableState.activeSetFingerprint;
    const committedDesiredSet =
      durableState.revision === state.revision + 1 &&
      durableState.pendingRestart === false &&
      durableFingerprint === ("sha256:" + expectedFingerprint) &&
      durableState.activeInstalled.length === resolution.result.ordered.length &&
      durableState.activeInstalled.every((mod, index) =>
        mod.descriptor.id === resolution.result!.ordered[index].descriptor.id &&
        mod.archiveHash === resolution.result!.ordered[index].archiveHash);

    if (committedDesiredSet) {
      const confirmedRuntime = await input.runtime.getActive(input.lobbyId);
      if (!confirmedRuntime || confirmedRuntime.fingerprint !== expectedFingerprint) {
        throw new MRSActivationRollbackError(
          "MRS state commit succeeded but the runtime does not match it. Stop this lobby and recover from the preserved backup.",
          originalError,
          new Error("Durable active set and runtime fingerprint differ."),
          backup,
        );
      }
      return {
        state: durableState,
        activeRuntime: confirmedRuntime,
        backup,
        migrated: worldChanged,
      };
    }

    if (durableState.revision !== state.revision) {
      throw new MRSActivationRollbackError(
        "MRS state changed during activation and does not match the desired set. Automatic rollback is unsafe; stop this lobby and reconcile.",
        originalError,
        new Error("Unexpected durable MRS state revision " + durableState.revision),
        backup,
      );
    }

    try {
      if (runtimeChanged) await input.runtime.restorePrevious(input.lobbyId, previousRuntime, state.activeInstalled, input.storageRoot, state.revision);
      if (worldChanged) await input.store.restoreWorld(input.lobbyId, oldWorld, oldWorld.revision + 1);
      if (prepared) await input.runtime.discardPrepared(prepared);
    } catch (rollbackError) {
      throw new MRSActivationRollbackError(
        "MRS activation failed and automatic rollback was incomplete. Preserve the backup and stop the server for recovery.",
        originalError,
        rollbackError,
        backup,
      );
    }
    throw originalError;
  }
}
