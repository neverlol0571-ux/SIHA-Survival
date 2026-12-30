import { createHash, randomBytes, verify as verifySignature } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import type { MRSModDescriptor, MRSOwnerGrant, MRSInstalledMod, MRSHash } from "../../src/mods/mrs-runtime-contract.js";
import { validateMRSDescriptor } from "../../src/mods/mrs-runtime-contract.js";
import { MRS_ARCHIVE_LIMITS, validateMRSArchiveIndex, type MRSArchiveEntry } from "../../src/mods/mrs-security-policy.js";
import { planMRSModChange, type MRSServerModState, type MRSModOperation } from "../../src/mods/mrs-server-state.js";

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export type MRSVerifiedFile = { path: string; bytes: Buffer };
export type MRSVerifiedArchive = {
  descriptor: MRSModDescriptor;
  archiveHash: MRSHash;
  files: MRSVerifiedFile[];
};

export type MRSLoaderOptions = {
  storageRoot: string;
  trustedPublisherKeys: Readonly<Record<string, string>>;
};

export type MRSInstallResult = {
  installed: MRSInstalledMod;
  packageDirectory: string;
  archiveHash: MRSHash;
};

function fail(message: string): never { throw new Error("MRS: " + message); }

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function safePath(raw: string): string {
  if (!raw || raw.length > MRS_ARCHIVE_LIMITS.maxPathLength || raw.includes("\0") || raw.includes("\uFEFF")) fail("invalid package path");
  const value = raw.replace(/\\/g, "/");
  if (value.startsWith("/") || /^[a-zA-Z]:/.test(value) || value.startsWith("//")) fail("absolute package path");
  const parts = value.split("/");
  if (parts.some(part => !part || part === "." || part === ".." || /[<>:"|?*]/.test(part))) fail("unsafe package path");
  return parts.join("/");
}

function findEocd(archive: Buffer): number {
  const minimum = Math.max(0, archive.length - 22 - 65_535);
  for (let offset = archive.length - 22; offset >= minimum; offset--) {
    if (archive.readUInt32LE(offset) === EOCD) {
      const commentLength = archive.readUInt16LE(offset + 20);
      if (offset + 22 + commentLength === archive.length) return offset;
    }
  }
  return fail("ZIP end-of-central-directory record not found");
}

function parseZip(archive: Buffer): MRSVerifiedFile[] {
  if (archive.length < 22 || archive.length > MRS_ARCHIVE_LIMITS.maxArchiveBytes) fail("archive size outside limit");
  const end = findEocd(archive);
  const disk = archive.readUInt16LE(end + 4);
  const centralDisk = archive.readUInt16LE(end + 6);
  const diskEntries = archive.readUInt16LE(end + 8);
  const totalEntries = archive.readUInt16LE(end + 10);
  const centralSize = archive.readUInt32LE(end + 12);
  const centralOffset = archive.readUInt32LE(end + 16);
  if (disk !== 0 || centralDisk !== 0 || diskEntries !== totalEntries) fail("multi-disk ZIP is forbidden");
  if (totalEntries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) fail("ZIP64 is forbidden");
  if (totalEntries < 1 || totalEntries > MRS_ARCHIVE_LIMITS.maxEntries) fail("entry count outside limit");
  if (centralOffset + centralSize !== end) fail("invalid central directory bounds");

  const records: Array<{ name: string; kind: "file" | "directory"; compressed: number; expanded: number; crc: number; method: number; flags: number; localOffset: number }> = [];
  let cursor = centralOffset;
  for (let index = 0; index < totalEntries; index++) {
    if (cursor + 46 > end || archive.readUInt32LE(cursor) !== CENTRAL) fail("invalid ZIP central directory entry");
    const madeBy = archive.readUInt16LE(cursor + 4);
    const flags = archive.readUInt16LE(cursor + 8);
    const method = archive.readUInt16LE(cursor + 10);
    const crc = archive.readUInt32LE(cursor + 16);
    const compressed = archive.readUInt32LE(cursor + 20);
    const expanded = archive.readUInt32LE(cursor + 24);
    const nameLength = archive.readUInt16LE(cursor + 28);
    const extraLength = archive.readUInt16LE(cursor + 30);
    const commentLength = archive.readUInt16LE(cursor + 32);
    const startDisk = archive.readUInt16LE(cursor + 34);
    const externalAttributes = archive.readUInt32LE(cursor + 38);
    const localOffset = archive.readUInt32LE(cursor + 42);
    const recordEnd = cursor + 46 + nameLength + extraLength + commentLength;
    if (recordEnd > end) fail("truncated central directory entry");
    if ((flags & 0x800) === 0) fail("ZIP entry names must use UTF-8");
    if (method !== 0 && method !== 8) fail("only STORE and DEFLATE are supported");
    const allowedFlags = 0x808 | (method === 8 ? 0x6 : 0);
    if ((flags & ~allowedFlags) !== 0) fail("encrypted or unsupported ZIP flags are forbidden");
    if (startDisk !== 0 || compressed === 0xffffffff || expanded === 0xffffffff || localOffset === 0xffffffff) fail("split or ZIP64 entry is forbidden");
    const extraStart = cursor + 46 + nameLength;
    for (let p = extraStart; p < extraStart + extraLength;) {
      if (p + 4 > extraStart + extraLength) fail("malformed ZIP extra field");
      const id = archive.readUInt16LE(p);
      const size = archive.readUInt16LE(p + 2);
      if (p + 4 + size > extraStart + extraLength) fail("truncated ZIP extra field");
      if (id === 0x0001) fail("ZIP64 extra field is forbidden");
      p += 4 + size;
    }
    let rawName: string;
    try { rawName = utf8.decode(archive.subarray(cursor + 46, cursor + 46 + nameLength)); }
    catch { return fail("invalid UTF-8 package path"); }
    const isDirectory = rawName.endsWith("/");
    const name = safePath(isDirectory ? rawName.slice(0, -1) : rawName);
    const hostSystem = madeBy >>> 8;
    const unixMode = externalAttributes >>> 16;
    const fileType = unixMode & 0xf000;
    if (hostSystem === 3 && fileType !== 0 && fileType !== 0x8000 && fileType !== 0x4000) fail("special files and links are forbidden");
    if (hostSystem === 3 && fileType === 0xa000) fail("symbolic links are forbidden");
    if (isDirectory && (compressed !== 0 || expanded !== 0 || crc !== 0 || method !== 0)) fail("directory entry must be an empty STORE entry");
    if (hostSystem === 3 && fileType === 0x4000 && !isDirectory) fail("directory metadata must use a directory path");
    if (hostSystem === 3 && fileType === 0x8000 && isDirectory) fail("file metadata cannot use a directory path");
    records.push({ name, kind: isDirectory ? "directory" : "file", compressed, expanded, crc, method, flags, localOffset });
    cursor = recordEnd;
  }
  if (cursor !== end) fail("central directory size mismatch");

  const index: MRSArchiveEntry[] = records.map(record => ({
    path: record.name,
    kind: record.kind,
    compressedBytes: record.compressed,
    expandedBytes: record.expanded,
  }));
  const validation = validateMRSArchiveIndex(index, archive.length);
  if (!validation.valid) fail(validation.errors.join("; "));

  const files: MRSVerifiedFile[] = [];
  const seen = new Set<string>();
  const occupiedRanges: Array<{ start: number; end: number }> = [];
  for (const record of records) {
    const key = record.name.toLocaleLowerCase("en-US");
    if (seen.has(key)) fail("duplicate normalized path");
    seen.add(key);
    const offset = record.localOffset;
    if (offset + 30 > centralOffset || archive.readUInt32LE(offset) !== LOCAL) fail("invalid local file header");
    const localFlags = archive.readUInt16LE(offset + 6);
    const localMethod = archive.readUInt16LE(offset + 8);
    const nameLength = archive.readUInt16LE(offset + 26);
    const extraLength = archive.readUInt16LE(offset + 28);
    const localCrc = archive.readUInt32LE(offset + 14);
    const localCompressed = archive.readUInt32LE(offset + 18);
    const localExpanded = archive.readUInt32LE(offset + 22);
    const dataStart = offset + 30 + nameLength + extraLength;
    const dataEnd = dataStart + record.compressed;
    if (dataEnd > centralOffset || localFlags !== record.flags || localMethod !== record.method) fail("local and central headers disagree");
    if ((record.flags & 8) === 0) {
      if (localCrc !== record.crc || localCompressed !== record.compressed || localExpanded !== record.expanded) {
        fail("local sizes or checksum disagree with central directory");
      }
    } else if (![0, record.crc].includes(localCrc) ||
        ![0, record.compressed].includes(localCompressed) ||
        ![0, record.expanded].includes(localExpanded)) {
      fail("invalid data-descriptor local header");
    }
    const localExtraStart = offset + 30 + nameLength;
    for (let p = localExtraStart; p < dataStart;) {
      if (p + 4 > dataStart) fail("malformed local ZIP extra field");
      const id = archive.readUInt16LE(p);
      const size = archive.readUInt16LE(p + 2);
      if (p + 4 + size > dataStart) fail("truncated local ZIP extra field");
      if (id === 0x0001) fail("local ZIP64 extra field is forbidden");
      p += 4 + size;
    }
    let localRecordEnd = dataEnd;
    if ((record.flags & 8) !== 0) {
      const hasSignature = dataEnd + 16 <= centralOffset &&
        archive.readUInt32LE(dataEnd) === 0x08074b50 &&
        archive.readUInt32LE(dataEnd + 4) === record.crc &&
        archive.readUInt32LE(dataEnd + 8) === record.compressed &&
        archive.readUInt32LE(dataEnd + 12) === record.expanded;
      const descriptorStart = hasSignature ? dataEnd + 4 : dataEnd;
      if (descriptorStart + 12 > centralOffset ||
          archive.readUInt32LE(descriptorStart) !== record.crc ||
          archive.readUInt32LE(descriptorStart + 4) !== record.compressed ||
          archive.readUInt32LE(descriptorStart + 8) !== record.expanded) {
        fail("invalid ZIP data descriptor");
      }
      localRecordEnd = descriptorStart + 12;
    }
    occupiedRanges.push({ start: offset, end: localRecordEnd });
    let localName: string;
    try { localName = utf8.decode(archive.subarray(offset + 30, offset + 30 + nameLength)); }
    catch { return fail("invalid local UTF-8 path"); }
    const localDirectory = localName.endsWith("/");
    const normalizedLocalName = safePath(localDirectory ? localName.slice(0, -1) : localName);
    if (normalizedLocalName !== record.name || localDirectory !== (record.kind === "directory")) {
      fail("local and central paths disagree");
    }
    const compressedBytes = archive.subarray(dataStart, dataEnd);
    let bytes: Buffer;
    try {
      bytes = record.method === 0
        ? Buffer.from(compressedBytes)
        : inflateRawSync(compressedBytes, { maxOutputLength: Math.min(MRS_ARCHIVE_LIMITS.maxSingleFileBytes, record.expanded + 1) });
    } catch { return fail("invalid or oversized DEFLATE stream"); }
    if (bytes.length !== record.expanded || crc32(bytes) !== record.crc) fail("file size or CRC mismatch");
    if (record.kind === "directory") {
      if (bytes.length !== 0) fail("directory entry must be empty");
    } else {
      files.push({ path: record.name, bytes });
    }
  }
  occupiedRanges.sort((a, b) => a.start - b.start);
  for (let i = 1; i < occupiedRanges.length; i++) {
    if (occupiedRanges[i].start < occupiedRanges[i - 1].end) fail("overlapping ZIP local records");
  }
  return files;
}

function assertWellFormedUnicode(value: string): void {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) fail("manifest contains an unpaired Unicode surrogate");
      index++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      fail("manifest contains an unpaired Unicode surrogate");
    }
  }
}

/** JSON.parse accepts duplicate object keys; reject them before canonicalization. */
function rejectDuplicateJsonKeys(source: string): void {
  let index = 0;
  const skipWhitespace = () => {
    while (index < source.length && (source[index] === " " || source[index] === "\n" ||
      source[index] === "\r" || source[index] === "\t")) index++;
  };
  const readString = (): string => {
    const start = index;
    if (source[index] !== '"') fail("invalid JSON string");
    index++;
    while (index < source.length) {
      const character = source[index];
      if (character === "\\") {
        index += 2;
        continue;
      }
      if (character === '"') {
        index++;
        try { return JSON.parse(source.slice(start, index)) as string; }
        catch { return fail("invalid JSON string"); }
      }
      index++;
    }
    return fail("unterminated JSON string");
  };
  const readValue = (depth: number): void => {
    if (depth > 64) fail("manifest JSON nesting exceeds 64 levels");
    skipWhitespace();
    const character = source[index];
    if (character === '"') { readString(); return; }
    if (character === "{") {
      index++;
      skipWhitespace();
      const keys = new Set<string>();
      if (source[index] === "}") { index++; return; }
      while (index < source.length) {
        skipWhitespace();
        const key = readString();
        if (keys.has(key)) fail("manifest contains a duplicate JSON object key");
        keys.add(key);
        skipWhitespace();
        if (source[index] !== ":") fail("invalid JSON object separator");
        index++;
        readValue(depth + 1);
        skipWhitespace();
        if (source[index] === "}") { index++; return; }
        if (source[index] !== ",") fail("invalid JSON object delimiter");
        index++;
      }
      return fail("unterminated JSON object");
    }
    if (character === "[") {
      index++;
      skipWhitespace();
      if (source[index] === "]") { index++; return; }
      while (index < source.length) {
        readValue(depth + 1);
        skipWhitespace();
        if (source[index] === "]") { index++; return; }
        if (source[index] !== ",") fail("invalid JSON array delimiter");
        index++;
      }
      return fail("unterminated JSON array");
    }
    const start = index;
    while (index < source.length && source[index] !== " " && source[index] !== "\n" && source[index] !== "\r" && source[index] !== "\t" && source[index] !== "," && source[index] !== "}" && source[index] !== "]") index++;
    if (start === index) fail("invalid JSON value");
  };
  readValue(0);
  skipWhitespace();
  if (index !== source.length) fail("trailing data after JSON manifest");
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "string") {
    assertWellFormedUnicode(value);
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail("non-finite manifest number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    // ECMAScript's default string sort compares UTF-16 code units, as JCS requires.
    return "{" + Object.keys(record).sort().map(key => {
      assertWellFormedUnicode(key);
      return JSON.stringify(key) + ":" + canonicalJson(record[key]);
    }).join(",") + "}";
  }
  return fail("unsupported manifest value");
}

function hashPayload(files: MRSVerifiedFile[]): MRSHash {
  const hash = createHash("sha256");
  for (const file of files.filter(file => file.path !== "manifest.json").sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))) {
    const name = Buffer.from(file.path, "utf8");
    const length = Buffer.alloc(4);
    length.writeUInt32BE(name.length);
    const size = Buffer.alloc(8);
    size.writeBigUInt64BE(BigInt(file.bytes.length));
    hash.update(length).update(name).update(size).update(file.bytes);
  }
  return ("sha256:" + hash.digest("hex")) as MRSHash;
}

export function verifyMRSArchive(archive: Buffer, trustedPublisherKeys: Readonly<Record<string, string>>): MRSVerifiedArchive {
  const files = parseZip(archive);
  const manifest = files.find(file => file.path === "manifest.json");
  if (!manifest || manifest.bytes.length > MRS_ARCHIVE_LIMITS.maxManifestBytes) fail("root manifest missing or too large");
  let parsed: unknown;
  let manifestText: string;
  try { manifestText = utf8.decode(manifest.bytes); }
  catch { return fail("manifest must be valid UTF-8"); }
  if (manifestText.charCodeAt(0) === 0xfeff) fail("manifest must not contain a UTF-8 BOM");
  rejectDuplicateJsonKeys(manifestText);
  try { parsed = JSON.parse(manifestText); }
  catch { return fail("manifest is not valid JSON"); }
  if (canonicalJson(parsed) !== manifestText) fail("manifest must use canonical JSON encoding");
  if (!validateMRSDescriptor(parsed)) fail("manifest schema validation failed");
  const descriptor = parsed as MRSModDescriptor;
  const packagePaths = new Set(files.map(file => file.path));
  if (!descriptor.entrypoint.endsWith(".wasm") || !packagePaths.has(descriptor.entrypoint)) fail("declared WASM entrypoint is missing from the archive");
  if (descriptor.client.packagePath && !packagePaths.has(descriptor.client.packagePath)) fail("declared client package is missing from the archive");
  if (hashPayload(files) !== descriptor.contentHash) fail("payload SHA-256 mismatch");
  const publicKey = trustedPublisherKeys[descriptor.signature.keyId];
  if (!publicKey) fail("publisher key is not trusted");
  const signatureBytes = Buffer.from(descriptor.signature.value, "base64");
  if (signatureBytes.length !== 64 || signatureBytes.toString("base64") !== descriptor.signature.value) {
    fail("invalid or non-canonical Ed25519 signature encoding");
  }
  const unsigned = structuredClone(descriptor);
  unsigned.signature.value = "";
  const signedBytes = Buffer.from("MRS2\n" + canonicalJson(unsigned), "utf8");
  if (!verifySignature(null, signedBytes, publicKey, signatureBytes)) fail("publisher signature verification failed");
  const archiveHash = "sha256:" + createHash("sha256").update(archive).digest("hex") as MRSHash;
  return { descriptor, archiveHash, files };
}

async function ensurePrivateDirectory(directory: string): Promise<void> {
  const absolute = path.resolve(directory);
  const parsed = path.parse(absolute);
  const segments = absolute.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let current = parsed.root;
  for (let index = 0; index < segments.length; index++) {
    current = path.join(current, segments[index]);
    try {
      await lstat(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      try { await mkdir(current, { mode: 0o700 }); }
      catch (mkdirError) {
        if ((mkdirError as NodeJS.ErrnoException).code !== "EEXIST") throw mkdirError;
      }
    }
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink()) {
      fail("storage path contains a non-directory or symbolic-link component");
    }
    if (index === segments.length - 1) await chmod(current, 0o700);
  }
  if (segments.length === 0) fail("storage root cannot be a filesystem root");
}

async function writeExclusive(filePath: string, bytes: Buffer): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const handle = await open(filePath, "wx", 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); }
  finally { await handle.close(); }
}

export async function installMRSArchive(input: {
  archive: Buffer;
  options: MRSLoaderOptions;
  ownerGrant: MRSOwnerGrant;
  actorIsOwner: boolean;
}): Promise<MRSInstallResult> {
  if (!input.actorIsOwner) fail("only the server owner may install mods");
  if (input.ownerGrant.modId.length === 0) fail("owner grant must identify the package");
  const verified = verifyMRSArchive(input.archive, input.options.trustedPublisherKeys);
  if (input.ownerGrant.modId !== verified.descriptor.id) fail("owner grant package ID mismatch");
  const approved = new Set(input.ownerGrant.capabilities);
  for (const capability of verified.descriptor.requestedCapabilities) {
    if (!approved.has(capability)) fail("owner has not granted capability " + capability);
  }

  const root = path.resolve(input.options.storageRoot);
  const quarantineRoot = path.join(root, "quarantine");
  const packagesRoot = path.join(root, "packages");
  await ensurePrivateDirectory(root);
  await ensurePrivateDirectory(quarantineRoot);
  await ensurePrivateDirectory(packagesRoot);
  const nonce = randomBytes(16).toString("hex");
  const staging = path.join(quarantineRoot, nonce);
  const finalDirectory = path.join(packagesRoot, verified.descriptor.id, verified.descriptor.version + "-" + verified.archiveHash.slice(7, 23));
  await mkdir(staging, { recursive: false, mode: 0o700 });
  try {
    await writeExclusive(path.join(staging, "package.mrs"), input.archive);
    for (const file of verified.files) await writeExclusive(path.join(staging, "content", ...file.path.split("/")), file.bytes);
    await ensurePrivateDirectory(path.dirname(finalDirectory));
    try { await stat(finalDirectory); fail("this exact package version is already present"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    await rename(staging, finalDirectory);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }

  const installed: MRSInstalledMod = {
    descriptor: verified.descriptor,
    archiveHash: verified.archiveHash,
    enabled: false,
    ownerGrant: input.ownerGrant,
  };
  return { installed, packageDirectory: finalDirectory, archiveHash: verified.archiveHash };
}

export async function removeStoredMRSArchive(input: {
  packageDirectory: string;
  storageRoot: string;
  actorIsOwner: boolean;
}): Promise<void> {
  if (!input.actorIsOwner) fail("only the server owner may remove mods");
  const root = path.resolve(input.storageRoot, "packages") + path.sep;
  const target = path.resolve(input.packageDirectory);
  if (!target.startsWith(root) || target === root.slice(0, -1)) fail("refusing to remove outside the MRS package store");
  await ensurePrivateDirectory(path.dirname(target));
  const info = await lstat(target);
  if (!info.isDirectory() || info.isSymbolicLink()) fail("refusing to remove a non-directory or linked package path");
  await rm(target, { recursive: true, force: false });
}

export async function readStoredMRSArchive(packageDirectory: string): Promise<Buffer> {
  await ensurePrivateDirectory(packageDirectory);
  const archivePath = path.join(packageDirectory, "package.mrs");
  const info = await lstat(archivePath);
  if (!info.isFile() || info.isSymbolicLink() || info.size > MRS_ARCHIVE_LIMITS.maxArchiveBytes ||
      (info.mode & 0o077) !== 0) fail("stored archive is invalid or not private");
  return readFile(archivePath);
}

/**
 * Installs or updates a verified package and then asks the trusted persistence
 * layer to compare-and-swap the server mod state. The caller must hold the
 * per-server MRS operation lock for the entire call.
 */
export async function installAndCommitMRSArchive(input: {
  archive: Buffer;
  options: MRSLoaderOptions;
  ownerGrant: MRSOwnerGrant;
  actorIsOwner: boolean;
  currentState: MRSServerModState;
  operation: Extract<MRSModOperation, { kind: "install" | "update" }>;
  nowIso: string;
  persistState: (next: MRSServerModState, expectedRevision: number) => Promise<boolean>;
}): Promise<{ result: MRSInstallResult; state: MRSServerModState }> {
  if (!input.actorIsOwner) fail("only the server owner may install or update mods");
  const result = await installMRSArchive({
    archive: input.archive,
    options: input.options,
    ownerGrant: input.ownerGrant,
    actorIsOwner: input.actorIsOwner,
  });
  try {
    if (input.operation.packageId !== result.installed.descriptor.id) fail("requested operation ID does not match the uploaded package");
    const plan = planMRSModChange(
      input.currentState,
      { ...input.operation, archiveHash: result.archiveHash },
      input.actorIsOwner,
      input.nowIso,
      result.installed,
    );
    if (!plan.accepted || !plan.nextState) fail(plan.detail ?? plan.reason ?? "mod state change rejected");
    const persisted = await input.persistState(plan.nextState, input.currentState.revision);
    if (!persisted) fail("server mod state changed concurrently; retry against the latest revision");
    return { result, state: plan.nextState };
  } catch (error) {
    // Keep the immutable package directory on ambiguous persistence failures.
    // The database may have committed even if the network response was lost;
    // a later reconciliation pass can safely garbage-collect unreferenced packages.
    throw error;
  }
}

/** Restore a removed package from its revision-bound quarantine tombstone. */
export async function restoreQuarantinedMRSArchive(input: {
  packageDirectory: string;
  storageRoot: string;
  removalRevision: number;
}): Promise<void> {
  if (!Number.isSafeInteger(input.removalRevision) || input.removalRevision < 1) {
    fail("invalid removal revision for package recovery");
  }
  const packagesRoot = path.resolve(input.storageRoot, "packages") + path.sep;
  const target = path.resolve(input.packageDirectory);
  if (!target.startsWith(packagesRoot)) fail("refusing to restore outside the MRS package store");
  const quarantineRoot = path.resolve(input.storageRoot, "quarantine");
  const tombstone = path.join(
    quarantineRoot,
    "removed-" + path.basename(target) + "-r" + input.removalRevision,
  );
  const sourceInfo = await lstat(tombstone);
  if (!sourceInfo.isDirectory() || sourceInfo.isSymbolicLink()) fail("quarantined package is not a real directory");
  try {
    await lstat(target);
    fail("package destination already exists; refusing to overwrite it");
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("MRS:")) throw error;
    if (typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code !== "ENOENT") throw error;
  }
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  await rename(tombstone, target);
}

/** Removes a package by first moving it to quarantine, then committing state. */
export async function removeAndCommitMRSArchive(input: {
  packageId: string;
  packageDirectory: string;
  options: MRSLoaderOptions;
  actorIsOwner: boolean;
  currentState: MRSServerModState;
  nowIso: string;
  persistState: (next: MRSServerModState, expectedRevision: number) => Promise<boolean>;
}): Promise<MRSServerModState> {
  if (!input.actorIsOwner) fail("only the server owner may remove mods");
  const plan = planMRSModChange(
    input.currentState,
    { kind: "remove", packageId: input.packageId },
    input.actorIsOwner,
    input.nowIso,
  );
  if (!plan.accepted || !plan.nextState) fail(plan.detail ?? plan.reason ?? "mod removal rejected");
  const packagesRoot = path.resolve(input.options.storageRoot, "packages") + path.sep;
  const target = path.resolve(input.packageDirectory);
  if (!target.startsWith(packagesRoot)) fail("refusing to remove outside the MRS package store");
  const info = await lstat(target);
  if (!info.isDirectory() || info.isSymbolicLink()) fail("package path is not a real directory");
  const quarantineRoot = path.resolve(input.options.storageRoot, "quarantine");
  await ensurePrivateDirectory(quarantineRoot);
  const tombstone = path.join(quarantineRoot, "removed-" + path.basename(target) + "-r" + plan.nextState.revision);
  await rename(target, tombstone);
  try {
    const persisted = await input.persistState(plan.nextState, input.currentState.revision);
    if (!persisted) fail("server mod state changed concurrently; package removal was rolled back");
  } catch (error) {
    await rename(tombstone, target);
    throw error;
  }
  // Keep the removed package in quarantine. A later activation rollback may
  // need the exact prior bytes; retention cleanup is a separate maintenance job.
  return plan.nextState;
}
