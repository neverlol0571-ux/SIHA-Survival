import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { MRSModOperation, MRSServerModState } from "../../src/mods/mrs-server-state.js";
import { planMRSModChange } from "../../src/mods/mrs-server-state.js";
import type { MRSCapability, MRSHash, MRSOwnerGrant } from "../../src/mods/mrs-runtime-contract.js";
import { MRS_ARCHIVE_LIMITS } from "../../src/mods/mrs-security-policy.js";
import { installAndCommitMRSArchive, removeAndCommitMRSArchive, type MRSLoaderOptions } from "./mrs-loader.js";
import { commitMRSServerState, loadMRSServerState } from "./mrs-persistence.js";

export type MRSAdminApiConfig = {
  supabaseUrl: string;
  publishableKey: string;
  serviceClient: SupabaseClient;
  storageRoot: string;
  trustedPublisherKeys: Readonly<Record<string, string>>;
};

const locks = new Map<string, Promise<void>>();
let activeMRSUploads = 0;
const MAX_CONCURRENT_MRS_UPLOADS = 2;
const CAPABILITIES = new Set<MRSCapability>([
  "world.read", "world.generate", "world.replace", "poi.register", "poi.replace",
  "rules.read", "rules.override.economy", "rules.override.survival",
  "rules.override.combat", "rules.override.building", "rules.override.progression",
  "rules.override.wipe", "items.register", "recipes.register", "entities.register",
  "events.subscribe", "events.publish", "storage.namespace", "ui.extension", "assets.register",
]);

function json(response: ServerResponse, status: number, body: Record<string, unknown>): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(body));
}

async function withLobbyLock<T>(lobbyId: string, operation: () => Promise<T>): Promise<T> {
  const previous = locks.get(lobbyId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const tail = previous.then(() => gate);
  locks.set(lobbyId, tail);
  await previous;
  try { return await operation(); }
  finally {
    release();
    if (locks.get(lobbyId) === tail) locks.delete(lobbyId);
  }
}

async function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += bytes.length;
    if (total > limit) throw Object.assign(new Error("Request body exceeds the allowed size."), { statusCode: 413 });
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, total);
}

function parseJson(bytes: Buffer): Record<string, unknown> {
  let value: unknown;
  try { value = JSON.parse(bytes.toString("utf8")); }
  catch { throw Object.assign(new Error("Request body must be valid JSON."), { statusCode: 400 }); }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw Object.assign(new Error("Request body must be a JSON object."), { statusCode: 400 });
  }
  return value as Record<string, unknown>;
}

async function authenticateOwner(
  request: IncomingMessage,
  config: MRSAdminApiConfig,
  lobbyId: string,
): Promise<{ userId: string } | null> {
  const authorization = request.headers.authorization;
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) return null;
  const token = authorization.slice(7).trim();
  if (token.length < 20 || token.length > 8192) return null;
  const userClient = createClient(config.supabaseUrl, config.publishableKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { headers: { Authorization: "Bearer " + token } },
  });
  const { data, error } = await userClient.auth.getUser(token);
  if (error || !data.user) return null;
  const { data: membership, error: membershipError } = await userClient
    .from("lobby_members")
    .select("member_role")
    .eq("lobby_id", lobbyId)
    .eq("user_id", data.user.id)
    .maybeSingle();
  if (membershipError || membership?.member_role !== "owner") return null;
  return { userId: data.user.id };
}

function getOperation(value: unknown, packageId: string): MRSModOperation {
  if (value === "enable") return { kind: "enable", packageId };
  if (value === "disable") return { kind: "disable", packageId };
  throw Object.assign(new Error("Operation must be enable or disable."), { statusCode: 400 });
}

async function commitSimpleOperation(input: {
  config: MRSAdminApiConfig;
  lobbyId: string;
  actorUserId: string;
  state: MRSServerModState;
  operation: MRSModOperation;
}): Promise<MRSServerModState> {
  const plan = planMRSModChange(input.state, input.operation, true, new Date().toISOString());
  if (!plan.accepted || !plan.nextState) {
    throw Object.assign(new Error(plan.detail ?? plan.reason ?? "MRS operation rejected."), { statusCode: 409 });
  }
  const committed = await commitMRSServerState({
    serviceClient: input.config.serviceClient,
    lobbyId: input.lobbyId,
    actorUserId: input.actorUserId,
    operation: input.operation,
    expectedRevision: input.state.revision,
    nextState: plan.nextState,
  });
  if (!committed) throw Object.assign(new Error("MRS state changed concurrently; reload and retry."), { statusCode: 409 });
  return plan.nextState;
}

export async function handleMRSAdminRequest(
  request: IncomingMessage,
  response: ServerResponse,
  config: MRSAdminApiConfig,
): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://localhost");
  const match = /^\/admin\/lobbies\/([0-9a-f-]{36})\/mods(?:\/([a-z0-9][a-z0-9._-]{2,63}))?$/.exec(url.pathname);
  if (!match) return false;
  const lobbyId = match[1].toLowerCase();
  const packageId = match[2] ?? null;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(lobbyId)) {
    json(response, 400, { error: "invalid_lobby_id" });
    return true;
  }
  if (!["GET", "POST", "PATCH", "DELETE"].includes(request.method ?? "")) {
    response.setHeader("allow", "GET, POST, PATCH, DELETE");
    json(response, 405, { error: "method_not_allowed" });
    return true;
  }

  let uploadSlotHeld = false;
  try {
    const actor = await authenticateOwner(request, config, lobbyId);
    if (!actor) {
      json(response, 403, { error: "owner_authentication_required" });
      return true;
    }

    await withLobbyLock(lobbyId, async () => {
      const state = await loadMRSServerState(config.serviceClient, lobbyId);
      if (request.method === "GET" && !packageId) {
        json(response, 200, { revision: state.revision, pending_restart: state.pendingRestart, active_set_fingerprint: state.activeSetFingerprint, installed: state.installed, active_installed: state.activeInstalled });
        return;
      }

      if (request.method === "POST" && !packageId) {
        const action = url.searchParams.get("action");
        if (action !== "install" && action !== "update") {
          json(response, 400, { error: "action_must_be_install_or_update" });
          return;
        }
        const contentType = request.headers["content-type"]?.split(";")[0].trim();
        if (contentType !== "application/vnd.minereal.mrs" && contentType !== "application/octet-stream") {
          json(response, 415, { error: "expected_mrs_archive_content_type" });
          return;
        }
        const declaredLength = Number(request.headers["content-length"] ?? 0);
        if (declaredLength > MRS_ARCHIVE_LIMITS.maxArchiveBytes) throw Object.assign(new Error("MRS archive exceeds the upload limit."), { statusCode: 413 });
        if (activeMRSUploads >= MAX_CONCURRENT_MRS_UPLOADS) throw Object.assign(new Error("MRS upload capacity is busy; retry shortly."), { statusCode: 429 });
        activeMRSUploads += 1;
        uploadSlotHeld = true;
        const archive = await readBody(request, MRS_ARCHIVE_LIMITS.maxArchiveBytes);
        const capabilityHeader = request.headers["x-mrs-capabilities"];
        let capabilities: MRSCapability[] = [];
        if (typeof capabilityHeader === "string") {
          let parsed: unknown;
          try { parsed = JSON.parse(capabilityHeader); } catch { throw Object.assign(new Error("x-mrs-capabilities must be JSON."), { statusCode: 400 }); }
          if (!Array.isArray(parsed) || parsed.some(item => typeof item !== "string" || !CAPABILITIES.has(item as MRSCapability))) {
            throw Object.assign(new Error("Owner capability grant contains invalid entries."), { statusCode: 400 });
          }
          capabilities = [...new Set(parsed as MRSCapability[])];
        }
        const options: MRSLoaderOptions = {
          storageRoot: config.storageRoot,
          trustedPublisherKeys: config.trustedPublisherKeys,
        };
        const ownerGrant: MRSOwnerGrant = {
          modId: "",
          capabilities,
          approvedAt: new Date().toISOString(),
          approvedBy: actor.userId,
        };
        const packageHeader = request.headers["x-mrs-package-id"];
        const packageIdHeader = typeof packageHeader === "string" ? packageHeader : "";
        const operation: Extract<MRSModOperation, { kind: "install" | "update" }> = {
          kind: action,
          packageId: packageIdHeader,
          archiveHash: ("sha256:" + "0".repeat(64)) as MRSHash,
        };
        if (!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(operation.packageId)) {
          throw Object.assign(new Error("x-mrs-package-id must contain the package ID."), { statusCode: 400 });
        }
        ownerGrant.modId = operation.packageId;
        await mkdir(config.storageRoot, { recursive: true, mode: 0o700 });
        const result = await installAndCommitMRSArchive({
          archive,
          options,
          ownerGrant,
          actorIsOwner: true,
          currentState: state,
          operation,
          nowIso: new Date().toISOString(),
          persistState: async (nextState, expectedRevision) => commitMRSServerState({
            serviceClient: config.serviceClient,
            lobbyId,
            actorUserId: actor.userId,
            operation: { kind: action, packageId: operation.packageId, archiveHash: nextState.installed.find(item => item.descriptor.id === operation.packageId)!.archiveHash },
            expectedRevision,
            nextState,
          }),
        });
        activeMRSUploads -= 1;
        uploadSlotHeld = false;
        json(response, 201, { ok: true, package_id: operation.packageId, archive_hash: result.result.archiveHash, revision: result.state.revision, enabled: false });
        return;
      }

      if (request.method === "PATCH" && packageId) {
        const body = parseJson(await readBody(request, 4096));
        const operation = getOperation(body.enabled === true ? "enable" : body.enabled === false ? "disable" : null, packageId);
        const nextState = await commitSimpleOperation({
          config, lobbyId, actorUserId: actor.userId, state, operation,
        });
        json(response, 200, { ok: true, revision: nextState.revision, pending_restart: nextState.pendingRestart });
        return;
      }

      if (request.method === "DELETE" && packageId) {
        const target = state.installed.find(item => item.descriptor.id === packageId);
        if (!target) throw Object.assign(new Error("Package is not installed."), { statusCode: 404 });
        const packageDirectory = path.join(config.storageRoot, "packages", packageId, target.descriptor.version + "-" + target.archiveHash.slice(7, 23));
        const options: MRSLoaderOptions = { storageRoot: config.storageRoot, trustedPublisherKeys: config.trustedPublisherKeys };
        const nextState = await removeAndCommitMRSArchive({
          packageId,
          packageDirectory,
          options,
          actorIsOwner: true,
          currentState: state,
          nowIso: new Date().toISOString(),
          persistState: async (next, expectedRevision) => commitMRSServerState({
            serviceClient: config.serviceClient,
            lobbyId,
            actorUserId: actor.userId,
            operation: { kind: "remove", packageId },
            expectedRevision,
            nextState: next,
          }),
        });
        json(response, 200, { ok: true, revision: nextState.revision, pending_restart: nextState.pendingRestart });
        return;
      }

      json(response, 404, { error: "route_not_found" });
    });
  } catch (error) {
    if (uploadSlotHeld) activeMRSUploads -= 1;
    const explicitStatus = typeof error === "object" && error !== null && "statusCode" in error
      ? Number((error as { statusCode: number }).statusCode) : null;
    const status = explicitStatus ?? (error instanceof Error && error.message.startsWith("MRS:") ? 422 : 500);
    const safeStatus = Number.isInteger(status) && status >= 400 && status < 600 ? status : 500;
    const safeMessage = safeStatus < 500 && error instanceof Error
      ? error.message
      : "MRS operation failed due to a server-side error.";
    json(response, safeStatus, { error: safeMessage });
  }
  return true;
}
