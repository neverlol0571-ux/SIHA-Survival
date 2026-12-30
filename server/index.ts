import { createServer, type IncomingMessage } from "node:http";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { handleMRSAdminRequest } from "./mods/mrs-admin-api.js";
import { loadMRSServerState } from "./mods/mrs-persistence.js";
import { checkMRSClientCompatibility, createMRSClientRequirements } from "./mods/mrs-client-compatibility.js";
import type { MRSInstalledMod } from "../src/mods/mrs-runtime-contract";
import { configFromLegacyLobby, createConfiguredSimulationWorld, getWorldClock, validateServerConfig, type ServerConfig } from "../src/game/server-config";
import {
  createEnvelope,
  isProtocolEnvelope,
  type MessageKind,
  type ProtocolEnvelope,
} from "../src/shared/protocol";
import {
  addPlayer,
  applyPlayerAction,
  createSimulationWorld,
  normalizeResourceMultiplier,
  advanceSurvival,
  advanceResourceRespawns,
  advanceDroppedBagDecay,
  normalizePlayerInventory,
  COMPONENT_ITEMS,
  emptyInventory,
  type PlayerAction,
  type SimulationWorld,
} from "../src/game/simulation";

const PORT = Number(process.env.PORT ?? 3001);
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const NODE_ENV = process.env.NODE_ENV ?? "development";
const MAX_PAYLOAD = 64 * 1024;
const MAX_MESSAGES_PER_SECOND = 30;
const AUTH_TIMEOUT_MS = 5_000;
const REVALIDATE_AUTH_MS = 10 * 60 * 1_000;
const UPSTREAM_HEALTH_CHECK_MS = 15_000;

if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error("SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY and server-only SUPABASE_SERVICE_ROLE_KEY are required.");
}
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65_535) {
  throw new Error("PORT must be a valid TCP port.");
}

const allowedOrigins = new Set(
  (process.env.ALLOWED_ORIGINS ?? (NODE_ENV === "production" ? "" : "http://localhost:5173,http://127.0.0.1:5173"))
    .split(",").map(value => value.trim()).filter(Boolean),
);
if (NODE_ENV === "production" && allowedOrigins.size === 0) {
  throw new Error("ALLOWED_ORIGINS must be configured in production.");
}

type AuthenticatedUser = { id: string; email?: string };
type Session = {
  lobbyId: string;
  world: SimulationWorld;
  config: ServerConfig;
  peers: Set<WebSocket>;
  socketsByPlayer: Map<string, Set<WebSocket>>;
  mutationQueue: Promise<void>;
  mrsActiveMods: MRSInstalledMod[];
};
type PeerState = {
  user: AuthenticatedUser | null;
  session: Session | null;
  lastClientSequence: number;
  serverSequence: number;
  messageWindowStartedAt: number;
  messagesInWindow: number;
  authTimer: ReturnType<typeof setTimeout> | null;
  authRefreshTimer: ReturnType<typeof setInterval> | null;
  queue: Promise<void>;
};

const sessions = new Map<string, Session>();
const loadingSessions = new Map<string, Promise<Session>>();
const peers = new WeakMap<WebSocket, PeerState>();
const persistenceClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
});
const MRS_STORAGE_ROOT = path.resolve(process.env.MRS_STORAGE_ROOT ?? path.join(process.cwd(), "data", "mrs"));
function loadTrustedMRSPublisherKeys(): Record<string, string> {
  const raw = process.env.MRS_TRUSTED_PUBLISHER_KEYS_JSON;
  if (!raw) return {};
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error("MRS_TRUSTED_PUBLISHER_KEYS_JSON must be valid JSON."); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("MRS trusted publisher keys must be a JSON object.");
  const result: Record<string, string> = {};
  for (const [keyId, publicKey] of Object.entries(value)) {
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(keyId) || typeof publicKey !== "string" || !publicKey.includes("BEGIN PUBLIC KEY")) {
      throw new Error("MRS trusted publisher key entries must contain valid key IDs and PEM public keys.");
    }
    result[keyId] = publicKey;
  }
  return result;
}
const mrsTrustedPublisherKeys = loadTrustedMRSPublisherKeys();

function send(socket: WebSocket, kind: MessageKind, payload: Record<string, unknown>, sessionId: string | null = null): void {
  if (socket.readyState !== WebSocket.OPEN) return;
  const state = peers.get(socket);
  socket.send(JSON.stringify(createEnvelope(kind, payload, {
    sessionId,
    sequence: state ? ++state.serverSequence : 0,
  })));
}

function sendError(socket: WebSocket, code: string, message: string, retryable = false): void {
  send(socket, "server.error", { code, message, retryable });
}

function closeWithError(socket: WebSocket, code: string, message: string, closeCode = 1008): void {
  sendError(socket, code, message);
  socket.close(closeCode, code.slice(0, 100));
}

function parseRawData(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  return Buffer.from(data).toString("utf8");
}

function isPlayerAction(value: unknown): value is PlayerAction {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const action = value as Record<string, unknown>;
  if (["harvest","eat_berries","build_shelter","build_campfire","build_chest","build_recycler","loot_bag","respawn","craft_stone_axe","craft_stone_pickaxe","craft_bandage","use_bandage","drink_water","fill_water_bottle","drink_water_bottle","use_campfire","rest_at_shelter"].includes(action.type as string)) return true;
  if ((action.type==="deposit_item"||action.type==="withdraw_item") && typeof action.item==="string" && ["wood","stone","berries","fiber","metal_fragments","scrap",...COMPONENT_ITEMS,"bandages","water_bottle"].includes(action.item) && Number.isSafeInteger(action.amount) && Number(action.amount)>0 && Number(action.amount)<=99999) return true;
  if (action.type === "recycle_item") return typeof action.item === "string" && COMPONENT_ITEMS.includes(action.item as typeof COMPONENT_ITEMS[number]) && Number.isSafeInteger(action.amount) && Number(action.amount) > 0 && Number(action.amount) <= 99999;
  if (action.type !== "move") return false;
  return Number.isInteger(action.dx) && Number.isInteger(action.dz)
    && [-1, 0, 1].includes(action.dx as number)
    && [-1, 0, 1].includes(action.dz as number);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isSimulationWorld(value: unknown, lobbyId: string): value is SimulationWorld {
  if (!isRecord(value)) return false;
  if (value.worldId !== "lobby-" + lobbyId) return false;
  if (![value.seed, value.width, value.depth, value.tick, value.revision].every(Number.isSafeInteger)) return false;
  if (value.resourceMultiplier !== undefined && !Number.isInteger(value.resourceMultiplier)) return false;
  if ((value.width as number) < 16 || (value.depth as number) < 16) return false;
  if ((value.width as number) > 2048 || (value.depth as number) > 2048) return false;
  if (!isRecord(value.players) || !isRecord(value.resources) || !isRecord(value.structures)) return false;
  for (const player of Object.values(value.players)) {
    if (!isRecord(player) || typeof player.playerId !== "string" || !isRecord(player.inventory)) return false;
    for (const stat of ["health", "hunger", "thirst"]) if (player[stat] !== undefined && (!Number.isFinite(player[stat]) || Number(player[stat]) < 0 || Number(player[stat]) > 100)) return false;
  }
  return true;
}

function serializeWorldSnapshot(world: SimulationWorld): SimulationWorld {
  // Resource placement is deterministic from the world seed. Store only depleted/changed nodes.
  const generated = createSimulationWorld(world.worldId, world.seed, world.width, world.depth);
  const changedResources: SimulationWorld["resources"] = {};
  for (const [cell, node] of Object.entries(world.resources)) {
    const original = generated.resources[cell];
    if (!original || original.remaining !== node.remaining) changedResources[cell] = node;
  }
  return { ...world, resources: changedResources, droppedBags: world.droppedBags ?? {}, storageContainers: world.storageContainers ?? {}, waterSources: world.waterSources ?? {} };
}

function hydrateWorldSnapshot(snapshot: SimulationWorld): SimulationWorld {
  const generated = createSimulationWorld(snapshot.worldId, snapshot.seed, snapshot.width, snapshot.depth);
  return {
    ...snapshot,
    resourceMultiplier: normalizeResourceMultiplier(snapshot.resourceMultiplier),
    players: Object.fromEntries(Object.entries(snapshot.players ?? {}).map(([id, player]) => [id, {
      ...player,
      inventory: normalizePlayerInventory(player.inventory),
      equipment: player.equipment ?? { stoneAxeDurability: 0, stonePickaxeDurability: 0 },
      experience: player.experience ?? 0,
      level: player.level ?? 1,
      alive: player.alive ?? true,
      deaths: player.deaths ?? 0,
      respawnAtTick: player.respawnAtTick ?? null,
      hungerTickRemainder: player.hungerTickRemainder ?? 0,
      thirstTickRemainder: player.thirstTickRemainder ?? 0,
      healthTickRemainder: player.healthTickRemainder ?? 0,
      lastSurvivalTick: player.lastSurvivalTick ?? snapshot.tick,
    }])),
    droppedBags: snapshot.droppedBags ?? {},
    storageContainers: snapshot.storageContainers ?? {},
    waterSources: snapshot.waterSources ?? generated.waterSources,
    resources: { ...generated.resources, ...snapshot.resources },
  };
}

async function saveWorldSnapshot(lobbyId: string, world: SimulationWorld): Promise<void> {
  const compactSnapshot = serializeWorldSnapshot(world);
  const { data, error } = await persistenceClient.rpc("siha_save_world_snapshot", {
    p_lobby_id: lobbyId,
    p_world_data: compactSnapshot,
    p_revision: world.revision,
  });
  if (error) throw new Error("Could not persist the authoritative world snapshot.");
  if (data !== true) throw new Error("A newer world revision already exists; refusing to overwrite it.");
}

async function loadOrCreateSession(lobbyId: string): Promise<Session> {
  const existing = sessions.get(lobbyId);
  if (existing) return existing;
  const pending = loadingSessions.get(lobbyId);
  if (pending) return pending;

  const loading = (async (): Promise<Session> => {
    const { data: lobby, error: lobbyError } = await persistenceClient.from("game_lobbies").select("resource_multiplier,server_config").eq("id", lobbyId).maybeSingle();
    if (lobbyError || !lobby) throw new Error("Could not load lobby settings.");
    const serverConfig = validateServerConfig(lobby.server_config) ? lobby.server_config : configFromLegacyLobby(lobby.resource_multiplier);
    const { data, error } = await persistenceClient.rpc("siha_load_world_snapshot", {
      p_lobby_id: lobbyId,
    });
    if (error) throw new Error("Could not load the saved world.");
    let world: SimulationWorld;
    if (data) {
      if (!isRecord(data) || !isSimulationWorld(data.world_data, lobbyId)) {
        throw new Error("The saved world snapshot is invalid.");
      }
      world = { ...hydrateWorldSnapshot(data.world_data), resourceMultiplier: serverConfig.economy.resourceMultiplier, gatherRespawnMultiplier: serverConfig.economy.gatherRespawnMultiplier, scrapMultiplier: serverConfig.economy.scrapMultiplier, componentMultiplier: serverConfig.economy.componentMultiplier, recyclerMultiplier: serverConfig.economy.recyclerMultiplier };
      if (Number(data.revision) !== world.revision) {
        throw new Error("The saved world revision does not match its snapshot.");
      }
    } else {
      world = createConfiguredSimulationWorld("lobby-" + lobbyId, serverConfig.map.seed || randomBytes(4).readUInt32BE(0), serverConfig);
      await saveWorldSnapshot(lobbyId, world);
    }
    const mrsState = await loadMRSServerState(persistenceClient, lobbyId);
    const session: Session = {
      lobbyId,
      world,
      config: serverConfig,
      mrsActiveMods: mrsState.activeInstalled,
      peers: new Set(),
      socketsByPlayer: new Map(),
      mutationQueue: Promise.resolve(),
    };
    sessions.set(lobbyId, session);
    return session;
  })();

  loadingSessions.set(lobbyId, loading);
  try {
    return await loading;
  } finally {
    loadingSessions.delete(lobbyId);
  }
}

async function mutateSession<T>(session: Session, operation: () => Promise<T>): Promise<T> {
  const result = session.mutationQueue.then(operation);
  session.mutationQueue = result.then(() => undefined, () => undefined);
  return result;
}

function snapshotFor(session: Session, currentPlayerId: string): Record<string, unknown> {
  const world = session.world;
  // MRS fields are optional for worlds created before the mod simulation adapter.
  const extended = world as SimulationWorld & {
    mrsObjects?: Record<string, { id: string; kind: string; x: number; z: number; ownerModId: string; metadata: Record<string, string | number | boolean> }>;
    mrsRuleOverrides?: Record<string, { value: number | boolean | string; ownerModId: string }>;
  };
  return {
    world_id: world.worldId,
    lobby_id: session.lobbyId,
    server_config: session.config,
    world_time: getWorldClock(world.tick, session.config),
    current_player_id: currentPlayerId,
    seed: world.seed,
    tick: world.tick,
    revision: world.revision,
    bounds: { min_x: 0, max_x: world.width - 1, min_z: 0, max_z: world.depth - 1 },
    players: Object.values(world.players),
    resources: Object.values(world.resources),
    dropped_bags: Object.values(world.droppedBags ?? {}),
    storage_containers: Object.values(world.storageContainers ?? {}),
    water_sources: Object.values(world.waterSources ?? {}),
    structures: Object.values(world.structures),
    mrs_objects: Object.values(extended.mrsObjects ?? {}),
    mrs_rule_overrides: extended.mrsRuleOverrides ?? {},
    mrs_manifest: (() => {
      const manifest = createMRSClientRequirements(session.mrsActiveMods);
      return { fingerprint: manifest.fingerprint, required_packages: manifest.required };
    })(),
  };
}

function broadcast(session: Session, kind: MessageKind, payload: Record<string, unknown>): void {
  for (const peer of session.peers) send(peer, kind, payload, session.lobbyId);
}

let upstreamAvailable = true;
function disconnectAllSessionsForUpstreamFailure(): void {
  upstreamAvailable = false;
  for (const session of sessions.values()) {
    for (const peer of [...session.peers]) {
      closeWithError(peer, "UPSTREAM_UNAVAILABLE", "Игровой сервер потерял связь с облачным хранилищем. Игровая сессия завершена.", 1012);
    }
  }
}

function detachFromSession(socket: WebSocket, state: PeerState): void {
  const session = state.session;
  if (!session || !state.user) return;
  session.peers.delete(socket);
  const playerSockets = session.socketsByPlayer.get(state.user.id);
  playerSockets?.delete(socket);
  if (playerSockets?.size === 0) {
    session.socketsByPlayer.delete(state.user.id);
    broadcast(session, "player.presence", { player_id: state.user.id, online: false });
  }
  state.session = null;
}

function createUserScopedSupabase(accessToken: string) {
  return createClient(SUPABASE_URL!, SUPABASE_PUBLISHABLE_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}

async function authenticate(token: string): Promise<AuthenticatedUser> {
  if (token.length < 20 || token.length > 8_192) throw new Error("Invalid access token.");
  const supabase = createUserScopedSupabase(token);
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) throw new Error("Supabase rejected the access token.");
  return { id: data.user.id, ...(data.user.email ? { email: data.user.email } : {}) };
}

async function isLobbyMember(userId: string, lobbyId: string, accessToken: string): Promise<boolean> {
  const supabase = createUserScopedSupabase(accessToken);
  const { data, error } = await supabase
    .from("lobby_members")
    .select("lobby_id")
    .eq("lobby_id", lobbyId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error("Could not verify lobby membership.");
  return Boolean(data);
}

async function handleAuthenticatedMessage(
  socket: WebSocket,
  state: PeerState,
  message: ProtocolEnvelope,
  accessToken: string,
): Promise<void> {
  if (!state.user) {
    if (message.kind !== "auth.authenticate" || typeof message.payload.access_token !== "string") {
      closeWithError(socket, "AUTH_REQUIRED", "Authenticate before sending game messages.");
      return;
    }
    try {
      const user = await authenticate(message.payload.access_token);
      if (socket.readyState !== WebSocket.OPEN) return;
      state.user = user;
      accessTokens.set(socket, message.payload.access_token);
      state.lastClientSequence = message.sequence;
      if (state.authTimer) clearTimeout(state.authTimer);
      state.authTimer = null;
      send(socket, "auth.accepted", { user_id: user.id });
      state.authRefreshTimer = setInterval(async () => {
        if (socket.readyState !== WebSocket.OPEN) return;
        try {
          await authenticate(accessToken);
        } catch {
          closeWithError(socket, "AUTH_EXPIRED", "Your session is no longer valid. Sign in again.");
          socket.close(4001, "Authentication expired");
        }
      }, REVALIDATE_AUTH_MS);
    } catch (error) {
      const messageText = error instanceof Error ? error.message : "Authentication failed.";
      closeWithError(socket, "AUTH_REJECTED", messageText);
      socket.close(4001, "Authentication rejected");
    }
    return;
  }

  if (message.kind === "auth.authenticate") {
    closeWithError(socket, "ALREADY_AUTHENTICATED", "This connection is already authenticated.");
    return;
  }
  if (message.sequence <= state.lastClientSequence) {
    closeWithError(socket, "INVALID_SEQUENCE", "Client sequence numbers must increase.");
    return;
  }
  state.lastClientSequence = message.sequence;

  switch (message.kind) {
    case "heartbeat":
      send(socket, "heartbeat", { server_time: new Date().toISOString() }, state.session?.lobbyId ?? null);
      return;

    case "session.join": {
      if (!upstreamAvailable) {
        sendError(socket, "UPSTREAM_UNAVAILABLE", "Облачное хранилище игрового сервера временно недоступно. Подключение будет возможно после восстановления связи.", true);
        return;
      }
      const lobbyId = message.payload.lobby_id;
      if (typeof lobbyId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(lobbyId)) {
        sendError(socket, "INVALID_LOBBY_ID", "A valid lobby ID is required.");
        return;
      }
      try {
        if (!await isLobbyMember(state.user.id, lobbyId, accessToken)) {
          sendError(socket, "LOBBY_ACCESS_DENIED", "You are not a member of this lobby.");
          return;
        }
      } catch {
        sendError(socket, "MEMBERSHIP_CHECK_FAILED", "Could not verify lobby access.", true);
        return;
      }

      let session: Session;
      try {
        session = await loadOrCreateSession(lobbyId);
        const compatibility = checkMRSClientCompatibility(session.mrsActiveMods, message.payload.mrs_packages ?? []);
        if (!compatibility.compatible) {
          sendError(socket, compatibility.code, "Для входа в этот мир нужны точные версии клиентских MRS-пакетов.", false);
          send(socket, "server.ack", {
            action: "session.join.rejected",
            mrs_fingerprint: compatibility.fingerprint,
            required_packages: compatibility.required,
            missing: compatibility.missing,
            mismatched: compatibility.mismatched,
            unexpected: compatibility.unexpected,
          }, lobbyId);
          return;
        }
        const existingSockets = session.socketsByPlayer.get(state.user.id);
        if (!existingSockets?.size && session.socketsByPlayer.size >= session.config.maxPlayers) {
          sendError(socket, "SERVER_FULL", "На сервере достигнут лимит игроков.", false);
          return;
        }
        detachFromSession(socket, state);
        await mutateSession(session, async () => {
          const updated = addPlayer(session.world, state.user!.id);
          if (updated !== session.world) {
            await saveWorldSnapshot(lobbyId, updated);
            session.world = updated;
          }
        });
      } catch {
        sendError(socket, "WORLD_STORAGE_UNAVAILABLE", "The world could not be restored or saved. Try again later.", true);
        return;
      }
      session.peers.add(socket);
      const playerSockets = session.socketsByPlayer.get(state.user.id) ?? new Set<WebSocket>();
      const wasOnline = playerSockets.size > 0;
      playerSockets.add(socket);
      session.socketsByPlayer.set(state.user.id, playerSockets);
      state.session = session;
      if (!wasOnline) {
        broadcast(session, "player.presence", { player_id: state.user.id, online: true, player: session.world.players[state.user.id] ?? null });
      }
      send(socket, "session.snapshot", snapshotFor(session, state.user.id), lobbyId);
      return;
    }

    case "session.leave":
      if (!state.session || (message.session_id && message.session_id !== state.session.lobbyId)) {
        sendError(socket, "NOT_IN_SESSION", "You are not in that session.");
        return;
      }
      detachFromSession(socket, state);
      send(socket, "server.ack", { action: "session.leave" }, message.session_id);
      return;

    case "session.snapshot.request":
      if (!state.session || message.session_id !== state.session.lobbyId) {
        sendError(socket, "NOT_IN_SESSION", "Join a session before requesting its snapshot.");
        return;
      }
      await state.session.mutationQueue;
      send(socket, "session.snapshot", snapshotFor(state.session, state.user.id), state.session.lobbyId);
      return;

    case "player.input": {
      const session = state.session;
      if (!session || message.session_id !== session.lobbyId) {
        sendError(socket, "NOT_IN_SESSION", "Join a session before sending player input.");
        return;
      }
      if (!isPlayerAction(message.payload.action)) {
        sendError(socket, "INVALID_ACTION", "Unsupported player action.");
        return;
      }
      try {
        await mutateSession(session, async () => {
          const serverTick = Math.max(session.world.tick + 1, Math.floor(Date.now() / 100));
          const agedWorld = advanceDroppedBagDecay(advanceResourceRespawns(advanceSurvival(session.world, serverTick, { hungerEnabled: session.config.survival.hungerEnabled, thirstEnabled: session.config.survival.thirstEnabled, regenerationMultiplier: session.config.survival.regenerationMultiplier, environmentDamageMultiplier: session.config.survival.environmentDamageMultiplier, keepInventoryOnDeath: session.config.progression.keepInventoryOnDeath }), serverTick, session.config.economy.gatherRespawnMultiplier), serverTick);
          if (agedWorld.revision !== session.world.revision) {
            await saveWorldSnapshot(session.lobbyId, agedWorld);
            session.world = agedWorld;
            broadcast(session, "world.event", { event: "survival.tick", dropped_bags: Object.values(agedWorld.droppedBags ?? {}), storage_containers: Object.values(agedWorld.storageContainers ?? {}), water_sources: Object.values(agedWorld.waterSources ?? {}) });
            for (const player of Object.values(agedWorld.players)) broadcast(session, "player.state", { player, revision: agedWorld.revision });
          }
          const resolved = applyPlayerAction(session.world, state.user!.id, message.payload.action as PlayerAction, serverTick);
          if (!resolved.result.accepted) {
            sendError(socket, resolved.result.code, "The server rejected that action.");
            return;
          }
          await saveWorldSnapshot(session.lobbyId, resolved.world);
          session.world = resolved.world;
          broadcast(session, "player.state", {
            player: resolved.result.player,
            revision: resolved.result.revision,
          });
          const actionTarget = message.payload.action as PlayerAction;
          const targetX = (actionTarget.type === "harvest" || actionTarget.type === "drink_water" || actionTarget.type === "fill_water_bottle") && Number.isInteger(actionTarget.x) ? actionTarget.x! : resolved.result.player.position.x;
          const targetZ = (actionTarget.type === "harvest" || actionTarget.type === "drink_water" || actionTarget.type === "fill_water_bottle") && Number.isInteger(actionTarget.z) ? actionTarget.z! : resolved.result.player.position.z;
          const cellKey = targetX + "," + targetZ;
          broadcast(session, "world.event", {
            event: resolved.result.event,
            dropped_bags: Object.values(session.world.droppedBags ?? {}), storage_containers: Object.values(session.world.storageContainers ?? {}), water_sources: Object.values(session.world.waterSources ?? {}),
            player_id: state.user!.id,
            revision: resolved.result.revision,
            resource_key: cellKey,
            resource: session.world.resources[cellKey] ?? null,
            structure_key: cellKey,
            structure: session.world.structures[cellKey] ?? null,
          });
          send(socket, "server.ack", { action: "player.input", revision: resolved.result.revision }, session.lobbyId);
        });
      } catch {
        disconnectAllSessionsForUpstreamFailure();
      }
      return;
    }

    case "profile.sync":
      sendError(socket, "NOT_IMPLEMENTED", "Profile sync is not part of this server build.");
      return;

    default:
      sendError(socket, "UNSUPPORTED_MESSAGE", "This message is not accepted from game clients.");
  }
}

function onConnection(socket: WebSocket): void {
  const state: PeerState = {
    user: null,
    session: null,
    lastClientSequence: 0,
    serverSequence: 0,
    messageWindowStartedAt: Date.now(),
    messagesInWindow: 0,
    authTimer: setTimeout(() => closeWithError(socket, "AUTH_TIMEOUT", "Authenticate within five seconds."), AUTH_TIMEOUT_MS),
    authRefreshTimer: null,
    queue: Promise.resolve(),
  };
  peers.set(socket, state);

  socket.on("message", (raw, isBinary) => {
    if (isBinary) {
      closeWithError(socket, "BINARY_NOT_SUPPORTED", "Only JSON text messages are supported.", 1003);
      return;
    }
    const now = Date.now();
    if (now - state.messageWindowStartedAt >= 1_000) {
      state.messageWindowStartedAt = now;
      state.messagesInWindow = 0;
    }
    state.messagesInWindow += 1;
    if (state.messagesInWindow > MAX_MESSAGES_PER_SECOND) {
      closeWithError(socket, "RATE_LIMITED", "Too many messages. Slow down.", 1008);
      return;
    }

    const text = parseRawData(raw);
    if (text.length > MAX_PAYLOAD) {
      closeWithError(socket, "PAYLOAD_TOO_LARGE", "Message exceeds the server limit.", 1009);
      return;
    }
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch {
      closeWithError(socket, "INVALID_JSON", "Message must be valid JSON.", 1003);
      return;
    }
    if (!isProtocolEnvelope(parsed)) {
      closeWithError(socket, "PROTOCOL_MISMATCH", "Expected a SIHA protocol v1 envelope.", 1002);
      return;
    }

    const token = state.user ? accessTokens.get(socket) : parsed.payload.access_token;
    if (typeof token !== "string") {
      closeWithError(socket, "AUTH_REQUIRED", "Missing access token.");
      return;
    }
    state.queue = state.queue.then(() => handleAuthenticatedMessage(socket, state, parsed, token)).catch(() => {
      sendError(socket, "INTERNAL_ERROR", "The server could not process that message.", true);
    });
  });

  socket.on("close", () => {
    if (state.authTimer) clearTimeout(state.authTimer);
    if (state.authRefreshTimer) clearInterval(state.authRefreshTimer);
    detachFromSession(socket, state);
    accessTokens.delete(socket);
  });
  socket.on("error", () => {
    // Socket errors are intentionally not logged with request or token data.
  });
}

const accessTokens = new WeakMap<WebSocket, string>();
const httpServer = createServer((request, response) => {
  if (request.url === "/health") {
    response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    response.end(JSON.stringify({ ok: true, service: "siha-game-server", protocol: 1, upstream_available: upstreamAvailable, active_sessions: sessions.size, connected_players: [...sessions.values()].reduce((count, session) => count + session.socketsByPlayer.size, 0) }));
    return;
  }
  const origin = request.headers.origin;
  if (request.url?.startsWith("/admin/") && origin && !allowedOrigins.has(origin)) {
    response.writeHead(403, { "content-type": "application/json", "cache-control": "no-store" });
    response.end(JSON.stringify({ error: "origin_not_allowed" }));
    return;
  }
  if (request.url?.startsWith("/admin/") && origin) {
    response.setHeader("access-control-allow-origin", origin);
    response.setHeader("vary", "Origin");
    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
        "access-control-allow-headers": "Authorization, Content-Type, X-MRS-Capabilities, X-MRS-Package-Id",
        "access-control-max-age": "600",
      });
      response.end();
      return;
    }
  }
  void handleMRSAdminRequest(request, response, {
    supabaseUrl: SUPABASE_URL!,
    publishableKey: SUPABASE_PUBLISHABLE_KEY!,
    serviceClient: persistenceClient,
    storageRoot: MRS_STORAGE_ROOT,
    trustedPublisherKeys: mrsTrustedPublisherKeys,
  }).then(handled => {
    if (!handled && !response.headersSent) {
      response.writeHead(404, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify({ error: "not_found" }));
    }
  }).catch(() => {
    if (!response.headersSent) {
      response.writeHead(500, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify({ error: "internal_error" }));
    }
  });
});

const webSocketServer = new WebSocketServer({
  noServer: true,
  maxPayload: MAX_PAYLOAD,
  perMessageDeflate: false,
  handleProtocols: protocols => protocols.has("siha.v1") ? "siha.v1" : false,
});

httpServer.on("upgrade", (request: IncomingMessage, socket, head) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  if (url.pathname !== "/ws") {
    socket.write("HTTP/1.1 404 Not Found\\r\\nConnection: close\\r\\n\\r\\n");
    socket.destroy();
    return;
  }
  const origin = request.headers.origin;
  if (origin && !allowedOrigins.has(origin)) {
    socket.write("HTTP/1.1 403 Forbidden\\r\\nConnection: close\\r\\n\\r\\n");
    socket.destroy();
    return;
  }
  const requestedProtocols = (request.headers["sec-websocket-protocol"] ?? "").split(",").map(value => value.trim());
  if (!requestedProtocols.includes("siha.v1")) {
    socket.write("HTTP/1.1 400 Bad Request\\r\\nConnection: close\\r\\n\\r\\n");
    socket.destroy();
    return;
  }
  webSocketServer.handleUpgrade(request, socket, head, upgraded => {
    webSocketServer.emit("connection", upgraded, request);
  });
});

webSocketServer.on("connection", onConnection);

const survivalTimer = setInterval(() => {
  const serverTick = Math.floor(Date.now() / 100);
  for (const session of sessions.values()) {
    void mutateSession(session, async () => {
      const tick = Math.max(session.world.tick + 1, serverTick);
      const survival = advanceSurvival(session.world, tick, {
        hungerEnabled: session.config.survival.hungerEnabled,
        thirstEnabled: session.config.survival.thirstEnabled,
        regenerationMultiplier: session.config.survival.regenerationMultiplier,
        environmentDamageMultiplier: session.config.survival.environmentDamageMultiplier,
        keepInventoryOnDeath: session.config.progression.keepInventoryOnDeath,
      });
      const respawned = advanceResourceRespawns(survival, tick, session.config.economy.gatherRespawnMultiplier);
      const aged = advanceDroppedBagDecay(respawned, tick);
      if (aged === session.world || aged.revision === session.world.revision) return;
      await saveWorldSnapshot(session.lobbyId, aged);
      session.world = aged;
      broadcast(session, "world.event", { event: "survival.tick", revision: aged.revision, tick: aged.tick, resources: Object.values(aged.resources), structures: Object.values(aged.structures), dropped_bags: Object.values(aged.droppedBags ?? {}), storage_containers: Object.values(aged.storageContainers ?? {}), water_sources: Object.values(aged.waterSources ?? {}) });
      for (const player of Object.values(aged.players)) {
        broadcast(session, "player.state", { player, revision: aged.revision });
      }
    }).catch(() => disconnectAllSessionsForUpstreamFailure());
  }
}, 10_000);
survivalTimer.unref();

const upstreamHealthTimer = setInterval(async () => {
  if (sessions.size === 0) return;
  try {
    const { error } = await persistenceClient.from("game_lobbies").select("id").limit(1);
    if (error) {
      if (upstreamAvailable) disconnectAllSessionsForUpstreamFailure();
      return;
    }
    upstreamAvailable = true;
  } catch {
    if (upstreamAvailable) disconnectAllSessionsForUpstreamFailure();
  }
}, UPSTREAM_HEALTH_CHECK_MS);
upstreamHealthTimer.unref();

httpServer.listen(PORT, "0.0.0.0", () => {
  console.log(`SIHA game server listening on :${PORT} (protocol v1)`);
});

function shutdown(): void {
  clearInterval(upstreamHealthTimer);
  clearInterval(survivalTimer);
  for (const session of sessions.values()) {
    for (const peer of session.peers) peer.close(1001, "Server shutting down");
  }
  void Promise.all([...sessions.values()].map(session => session.mutationQueue)).finally(() => {
    webSocketServer.close();
    httpServer.close(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
