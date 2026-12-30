import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MRSModOperation, MRSServerModState } from "../../src/mods/mrs-server-state.js";
import type { MRSHash } from "../../src/mods/mrs-runtime-contract.js";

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
      !Array.isArray(state.installed) || typeof state.pendingRestart !== "boolean") {
    throw new Error("Persisted MRS state failed structural validation.");
  }
  return state;
}

export async function commitMRSServerState(input: {
  serviceClient: SupabaseClient;
  lobbyId: string;
  actorUserId: string;
  operation: MRSModOperation;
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
