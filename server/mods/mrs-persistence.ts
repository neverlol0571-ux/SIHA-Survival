import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MRSModOperation, MRSServerModState } from "../../src/mods/mrs-server-state.js";
import { validateMRSDescriptor, type MRSCapability, type MRSHash, type MRSInstalledMod } from "../../src/mods/mrs-runtime-contract.js";
import type { SimulationWorld } from "../../src/game/simulation.js";
import type { MRSActivationStore } from "./mrs-activation.js";

function isInstalledMod(value: unknown): value is MRSInstalledMod {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const descriptor = item.descriptor;
  if (!validateMRSDescriptor(descriptor) || typeof item.enabled !== "boolean" ||
      typeof item.archiveHash !== "string" || !/^sha256:[a-f0-9]{64}$/.test(item.archiveHash) ||
      !item.ownerGrant || typeof item.ownerGrant !== "object" || Array.isArray(item.ownerGrant)) return false;
  const grant = item.ownerGrant as Record<string, unknown>;
  return grant.modId === descriptor.id && Array.isArray(grant.capabilities) &&
    grant.capabilities.every(capability => typeof capability === "string" &&
      descriptor.requestedCapabilities.includes(capability as MRSCapability)) &&
    typeof grant.approvedAt === "string" && Number.isFinite(Date.parse(grant.approvedAt)) &&
    typeof grant.approvedBy === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(grant.approvedBy);
}

function canonical(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("MRS state contains a non-finite number.");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return "{" + Object.keys(record).sort().map(key => JSON.stringify(key) + ":" + canonical(record[key])).join(",") + "}";
  }
  throw new Error("MRS state contains an unsupported value.");
}

export function hashMRSState(state: MRSServerModState): MRSHash {
  return "sha256:" + createHash("sha256").update(canonical(state), "utf8").digest("hex") as MRSHash;
}

export async function loadMRSServerState(
  serviceClient: SupabaseClient,
  lobbyId: string,
): Promise<MRSServerModState> {
  const { data, error } = await serviceClient.rpc("siha_load_lobby_mod_state", {
    p_lobby_id: lobbyId,
  });
  if (error) throw new Error("Could not load the server's MRS state.");
  const row = Array.isArray(data) ? data[0] : null;
  if (!row) {
    return {
      schemaVersion: 1,
      revision: 0,
      activeSetFingerprint: null,
      worldSchemaVersion: 1,
      installed: [],
      activeInstalled: [],
      pendingRestart: false,
      lastChangedAt: null,
    };
  }
  if (!Number.isSafeInteger(Number(row.revision)) || Number(row.revision) < 0 ||
      !row.state || typeof row.state !== "object" || Array.isArray(row.state)) {
    throw new Error("Persisted MRS state is malformed.");
  }
  const state = row.state as MRSServerModState;
  if (state.schemaVersion !== 1 || state.revision !== Number(row.revision) ||
      !Number.isSafeInteger(state.worldSchemaVersion) || state.worldSchemaVersion < 1 ||
      !Array.isArray(state.installed) || !state.installed.every(isInstalledMod) ||
      typeof state.pendingRestart !== "boolean" ||
      (state.activeSetFingerprint !== null && (typeof state.activeSetFingerprint !== "string" || !/^sha256:[a-f0-9]{64}$/.test(state.activeSetFingerprint))) ||
      (state.lastChangedAt !== null && (typeof state.lastChangedAt !== "string" || !Number.isFinite(Date.parse(state.lastChangedAt))))) {
    throw new Error("Persisted MRS state failed structural validation.");
  }
  // Backward-compatible hydration: older state rows predate activeInstalled.
  if (state.activeInstalled === undefined) state.activeInstalled = [];
  if (!Array.isArray(state.activeInstalled) || !state.activeInstalled.every(isInstalledMod)) {
    throw new Error("Persisted active MRS package snapshot is malformed.");
  }
  return state;
}

export async function commitMRSServerState(input: {
  serviceClient: SupabaseClient;
  lobbyId: string;
  actorUserId: string | null;
  operation: MRSModOperation | { kind: "activate"; packageId: string };
  expectedRevision: number;
  nextState: MRSServerModState;
}): Promise<boolean> {
  if (input.nextState.revision !== input.expectedRevision + 1) {
    throw new Error("MRS state revision must advance exactly once.");
  }
  const stateHash = hashMRSState(input.nextState);
  const { data, error } = await input.serviceClient.rpc("siha_commit_lobby_mod_state", {
    p_lobby_id: input.lobbyId,
    p_expected_revision: input.expectedRevision,
    p_new_state: input.nextState,
    p_actor_user_id: input.actorUserId,
    p_operation: input.operation.kind,
    p_package_id: input.operation.packageId,
    p_state_hash: stateHash,
  });
  if (error) throw new Error("Could not commit the server's MRS state.");
  return data === true;
}


/** Adapts the server-only Supabase RPCs to the transactional MRS activator. */
export function createMRSActivationStore(serviceClient: SupabaseClient): MRSActivationStore {
  const loadWorld = async (lobbyId: string): Promise<SimulationWorld> => {
    const { data, error } = await serviceClient.rpc("siha_load_world_snapshot", { p_lobby_id: lobbyId });
    if (error || !data || typeof data !== "object" || !("world_data" in data)) {
      throw new Error("Could not load the authoritative world for MRS activation.");
    }
    const world = (data as { world_data: unknown }).world_data as SimulationWorld;
    if (!world || world.worldId !== "lobby-" + lobbyId ||
        !Number.isSafeInteger(world.revision) || !world.players || !world.resources || !world.structures) {
      throw new Error("The authoritative world snapshot is malformed.");
    }
    if (Number((data as { revision?: unknown }).revision) !== world.revision) {
      throw new Error("The world snapshot revision is inconsistent.");
    }
    return world;
  };

  return {
    loadState: lobbyId => loadMRSServerState(serviceClient, lobbyId),
    loadWorld,
    async saveWorld(lobbyId, world) {
      const { data, error } = await serviceClient.rpc("siha_save_world_snapshot", {
        p_lobby_id: lobbyId,
        p_world_data: world,
        p_revision: world.revision,
      });
      if (error || data !== true) throw new Error("Could not persist the migrated MRS world.");
    },
    async restoreWorld(lobbyId, backupWorld, minimumNextRevision) {
      const current = await loadWorld(lobbyId);
      const restored: SimulationWorld = {
        ...backupWorld,
        revision: Math.max(current.revision + 1, minimumNextRevision),
        tick: Math.max(current.tick + 1, backupWorld.tick),
      };
      const { data, error } = await serviceClient.rpc("siha_save_world_snapshot", {
        p_lobby_id: lobbyId,
        p_world_data: restored,
        p_revision: restored.revision,
      });
      if (error || data !== true) throw new Error("Could not restore the world from the MRS backup.");
    },
    async commitState({ lobbyId, expectedRevision, nextState, packageId, operation }) {
      return commitMRSServerState({
        serviceClient,
        lobbyId,
        actorUserId: null,
        operation: { kind: operation, packageId },
        expectedRevision,
        nextState,
      });
    },
  };
}
