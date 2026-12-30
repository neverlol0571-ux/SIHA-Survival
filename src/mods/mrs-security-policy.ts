/** Security limits for untrusted .MRS package intake and WASM execution. */

export const MRS_ARCHIVE_LIMITS = Object.freeze({
  maxArchiveBytes: 128 * 1024 * 1024,
  maxEntries: 10_000,
  maxSingleFileBytes: 32 * 1024 * 1024,
  maxTotalExpandedBytes: 512 * 1024 * 1024,
  maxCompressionRatio: 100,
  maxPathLength: 240,
  maxManifestBytes: 256 * 1024,
});

export const MRS_WASM_LIMITS = Object.freeze({
  maxModuleBytes: 32 * 1024 * 1024,
  maxImports: 64,
  maxExports: 64,
  maxLinearMemoryBytes: 128 * 1024 * 1024,
  maxTableElements: 100_000,
  maxCallStackDepth: 512,
  maxWasmStackBytes: 512 * 1024,
  fuelPerTick: 2_000_000,
  maxOutputBytesPerTick: 2 * 1024 * 1024,
  maxPersistentNamespaceBytes: 16 * 1024 * 1024,
  wallClockBudgetMsPerTick: 20,
  memory64Enabled: false,
  multiMemoryEnabled: false,
  relaxedSimdEnabled: false,
  memoryInitCopyOnWriteEnabled: false,
});

export type MRSArchiveEntry = {
  path: string;
  kind: "file" | "directory" | "symlink" | "hardlink";
  compressedBytes: number;
  expandedBytes: number;
};

export type MRSArchiveValidation = {
  valid: boolean;
  errors: string[];
  normalizedPaths: string[];
};

function normalizePackagePath(input: string): string | null {
  if (!input || input.length > MRS_ARCHIVE_LIMITS.maxPathLength || input.includes("\0") || input.includes("\uFEFF")) return null;
  const slash = input.replace(/\\/g, "/");
  if (slash.startsWith("/") || /^[a-zA-Z]:/.test(slash) || slash.startsWith("//")) return null;
  const segments = slash.split("/");
  if (segments.some(segment => !segment || segment === "." || segment === "..")) return null;
  if (segments.some(segment => /[<>:"|?*]/.test(segment))) return null;
  return segments.join("/");
}

/** Validate archive directory metadata before any file is extracted. */
export function validateMRSArchiveIndex(
  entries: MRSArchiveEntry[],
  archiveBytes: number,
): MRSArchiveValidation {
  const errors: string[] = [];
  const normalizedPaths: string[] = [];
  if (!Number.isSafeInteger(archiveBytes) || archiveBytes < 1 || archiveBytes > MRS_ARCHIVE_LIMITS.maxArchiveBytes) {
    errors.push("Archive size is outside the permitted limit.");
  }
  if (!Array.isArray(entries) || entries.length === 0 || entries.length > MRS_ARCHIVE_LIMITS.maxEntries) {
    errors.push("Archive entry count is outside the permitted limit.");
    return { valid: false, errors, normalizedPaths };
  }
  let expandedTotal = 0;
  const seen = new Set<string>();
  for (const entry of entries) {
    const path = typeof entry.path === "string" ? normalizePackagePath(entry.path) : null;
    if (!path) { errors.push("Archive contains an unsafe or invalid path."); continue; }
    const key = path.toLocaleLowerCase("en-US");
    if (seen.has(key)) errors.push(`Duplicate path after normalization: ${path}`);
    seen.add(key);
    normalizedPaths.push(path);
    if (entry.kind === "symlink" || entry.kind === "hardlink") {
      errors.push(`Links are not allowed in packages: ${path}`);
      continue;
    }
    if (!Number.isSafeInteger(entry.compressedBytes) || entry.compressedBytes < 0 ||
        !Number.isSafeInteger(entry.expandedBytes) || entry.expandedBytes < 0) {
      errors.push(`Invalid file size metadata: ${path}`);
      continue;
    }
    if (entry.kind === "file") {
      if (entry.expandedBytes > MRS_ARCHIVE_LIMITS.maxSingleFileBytes) errors.push(`File exceeds size limit: ${path}`);
      expandedTotal += entry.expandedBytes;
      const ratio = entry.compressedBytes === 0
        ? (entry.expandedBytes > 0 ? Number.POSITIVE_INFINITY : 1)
        : entry.expandedBytes / entry.compressedBytes;
      if (ratio > MRS_ARCHIVE_LIMITS.maxCompressionRatio) errors.push(`Compression ratio exceeds limit: ${path}`);
      if (path === "manifest.json" && entry.expandedBytes > MRS_ARCHIVE_LIMITS.maxManifestBytes) {
        errors.push("Manifest exceeds its size limit.");
      }
    }
  }
  if (expandedTotal > MRS_ARCHIVE_LIMITS.maxTotalExpandedBytes) errors.push("Expanded package size exceeds the total limit.");
  if (!seen.has("manifest.json")) errors.push("Package root must contain manifest.json.");
  return { valid: errors.length === 0, errors, normalizedPaths };
}
