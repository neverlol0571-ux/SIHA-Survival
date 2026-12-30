import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, lstat, rm } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import type { MRSServerModState } from "../../src/mods/mrs-server-state.js";
import type { SimulationWorld } from "../../src/game/simulation.js";

export type MRSBackupDocument = {
  format: "MRS-BACKUP";
  version: 1;
  lobbyId: string;
  createdAt: string;
  state: MRSServerModState;
  world: SimulationWorld;
};

export type MRSBackupRef = {
  directory: string;
  documentPath: string;
  sha256: string;
  createdAt: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

async function ensurePrivateDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("MRS backup path must be a real directory.");
  await chmod(directory, 0o700);
}

function validateDocument(value: unknown, lobbyId: string): value is MRSBackupDocument {
  if (!isRecord(value) || value.format !== "MRS-BACKUP" || value.version !== 1 ||
      value.lobbyId !== lobbyId || typeof value.createdAt !== "string" ||
      !isRecord(value.state) || !isRecord(value.world)) return false;
  const state = value.state;
  const world = value.world;
  return state.schemaVersion === 1 && Number.isSafeInteger(state.revision) &&
    Array.isArray(state.installed) && Number.isSafeInteger(state.worldSchemaVersion) &&
    world.worldId !== undefined && world.revision !== undefined &&
    world.players !== undefined && world.resources !== undefined && world.structures !== undefined;
}

/** Write an immutable, checksum-protected backup before any mod activation. */
export async function createMRSBackup(input: {
  storageRoot: string;
  lobbyId: string;
  state: MRSServerModState;
  world: SimulationWorld;
  now?: Date;
}): Promise<MRSBackupRef> {
  if (!/^[0-9a-f-]{36}$/i.test(input.lobbyId)) throw new Error("Invalid lobby ID for MRS backup.");
  const now = input.now ?? new Date();
  const createdAt = now.toISOString();
  const root = path.resolve(input.storageRoot, "backups", input.lobbyId);
  await ensurePrivateDirectory(root);
  const nonce = randomBytes(8).toString("hex");
  const stamp = createdAt.replace(/[:.]/g, "-");
  const finalDirectory = path.join(root, stamp + "-" + nonce);
  const temporaryDirectory = finalDirectory + ".pending";
  await ensurePrivateDirectory(temporaryDirectory);
  const document: MRSBackupDocument = {
    format: "MRS-BACKUP",
    version: 1,
    lobbyId: input.lobbyId,
    createdAt,
    state: structuredClone(input.state),
    world: structuredClone(input.world),
  };
  const bytes = Buffer.from(JSON.stringify(document), "utf8");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const documentPath = path.join(temporaryDirectory, "backup.json");
  let handle: FileHandle | undefined;
  try {
    handle = await open(documentPath, "wx", 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = undefined;
    const metadataPath = path.join(temporaryDirectory, "manifest.json");
    const metadata = Buffer.from(JSON.stringify({
      format: "MRS-BACKUP-MANIFEST",
      version: 1,
      sha256,
      bytes: bytes.length,
      createdAt,
    }), "utf8");
    const meta = await open(metadataPath, "wx", 0o600);
    await meta.writeFile(metadata);
    await meta.sync();
    await meta.close();
    await chmod(documentPath, 0o400);
    await chmod(metadataPath, 0o400);
    await chmod(temporaryDirectory, 0o500);
    await rename(temporaryDirectory, finalDirectory);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    await chmod(temporaryDirectory, 0o700).catch(() => undefined);
    await rm(temporaryDirectory, { recursive: true, force: true });
    throw error;
  }
  return {
    directory: finalDirectory,
    documentPath: path.join(finalDirectory, "backup.json"),
    sha256,
    createdAt,
  };
}

/** Verify checksum and envelope before a backup can be used for recovery. */
export async function readMRSBackup(
  storageRoot: string,
  directory: string,
  expectedLobbyId: string,
): Promise<{ document: MRSBackupDocument; sha256: string }> {
  const resolved = path.resolve(directory);
  const backupRoot = path.resolve(storageRoot, "backups", expectedLobbyId) + path.sep;
  if (!resolved.startsWith(backupRoot)) throw new Error("MRS backup path is outside the expected lobby backup directory.");
  const directoryInfo = await lstat(resolved);
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) throw new Error("MRS backup directory is not trusted.");
  const manifestPath = path.join(resolved, "manifest.json");
  const documentPath = path.join(resolved, "backup.json");
  const [manifestInfo, documentInfo] = await Promise.all([lstat(manifestPath), lstat(documentPath)]);
  if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink() || !documentInfo.isFile() || documentInfo.isSymbolicLink() || documentInfo.size > 256 * 1024 * 1024 || manifestInfo.size > 4096) {
    throw new Error("MRS backup files are not regular files or exceed recovery limits.");
  }
  const [manifestBytes, documentBytes] = await Promise.all([readFile(manifestPath), readFile(documentPath)]);
  let manifest: unknown;
  let parsed: unknown;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8"));
    parsed = JSON.parse(documentBytes.toString("utf8"));
  } catch {
    throw new Error("MRS backup metadata or document is not valid JSON.");
  }
  const digest = createHash("sha256").update(documentBytes).digest("hex");
  if (!isRecord(manifest) || manifest.format !== "MRS-BACKUP-MANIFEST" ||
      manifest.version !== 1 || manifest.sha256 !== digest || manifest.bytes !== documentBytes.length) {
    throw new Error("MRS backup checksum or manifest validation failed.");
  }
  if (!validateDocument(parsed, expectedLobbyId)) throw new Error("MRS backup document failed structural validation.");
  return { document: parsed, sha256: digest };
}
