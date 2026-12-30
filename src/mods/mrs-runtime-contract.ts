/**
 * MRS v2 runtime contracts.
 *
 * This module describes deterministic mod activation and rule resolution.
 * It deliberately does not execute package code. Execution belongs to the
 * isolated server-side WASM runtime, never to the browser client.
 */

export type MRSModId = string;
export type MRSHash = `sha256:${string}`;

export type MRSCapability =
  | "world.read"
  | "world.generate"
  | "world.replace"
  | "poi.register"
  | "poi.replace"
  | "rules.read"
  | "rules.override.economy"
  | "rules.override.survival"
  | "rules.override.combat"
  | "rules.override.building"
  | "rules.override.progression"
  | "rules.override.wipe"
  | "items.register"
  | "recipes.register"
  | "entities.register"
  | "events.subscribe"
  | "events.publish"
  | "storage.namespace"
  | "ui.extension"
  | "assets.register";

export type MRSModDependency = {
  id: MRSModId;
  versionRange: string;
  optional?: boolean;
};

export type MRSModDescriptor = {
  format: "MRS";
  formatVersion: 2;
  id: MRSModId;
  name: string;
  version: string;
  author: string;
  description: string;
  gameApi: string;
  runtime: "mrs-wasm32-v1";
  entrypoint: string;
  contentHash: MRSHash;
  signature: {
    algorithm: "ed25519";
    keyId: string;
    value: string;
  };
  requestedCapabilities: MRSCapability[];
  dependencies: MRSModDependency[];
  conflicts: MRSModId[];
  loadAfter: MRSModId[];
  loadPriority: number;
  server: {
    required: boolean;
    minimumVersion: string;
    maximumVersion?: string;
  };
  client: {
    required: boolean;
    packagePath?: string;
    exactVersion: boolean;
  };
  world: {
    providesCustomGenerator: boolean;
    providesCustomMap: boolean;
    providesPoi: boolean;
    migrationId?: string;
  };
  overrides: Array<{
    key: string;
    value: unknown;
    priority: number;
    requiresOwnerApproval: boolean;
  }>;
};

export type MRSOwnerGrant = {
  modId: MRSModId;
  capabilities: MRSCapability[];
  approvedAt: string;
  approvedBy: string;
};

export type MRSInstalledMod = {
  descriptor: MRSModDescriptor;
  archiveHash: MRSHash;
  enabled: boolean;
  ownerGrant: MRSOwnerGrant;
};

export type MRSActivationErrorCode =
  | "duplicate-mod"
  | "missing-dependency"
  | "dependency-version"
  | "declared-conflict"
  | "dependency-cycle"
  | "capability-not-approved"
  | "invalid-load-order"
  | "client-package-required"
  | "world-migration-required";

export type MRSActivationError = {
  code: MRSActivationErrorCode;
  modId: MRSModId;
  relatedModId?: MRSModId;
  detail: string;
};

export type MRSResolvedModSet = {
  ordered: MRSInstalledMod[];
  modded: boolean;
  /** Canonical input; the trusted host computes SHA-256 before persistence. */
  fingerprintInput: string;
  effectiveCapabilities: Record<MRSModId, MRSCapability[]>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const isString = (value: unknown, max = 256): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;

const isHash = (value: unknown): value is MRSHash =>
  typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value);

const isSemVer = (value: unknown): value is string =>
  typeof value === "string" && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value);

const isSafePackagePath = (value: unknown): value is string => {
  if (!isString(value, 256) || value.includes("\\") || value.includes("\0") || value.includes("\uFEFF")) return false;
  if (value.startsWith("/") || /^[a-zA-Z]:/.test(value)) return false;
  const parts = value.split("/");
  return parts.every(part => part.length > 0 && part !== "." && part !== "..");
};

const CAPABILITIES = new Set<MRSCapability>([
  "world.read", "world.generate", "world.replace", "poi.register", "poi.replace",
  "rules.read", "rules.override.economy", "rules.override.survival",
  "rules.override.combat", "rules.override.building", "rules.override.progression",
  "rules.override.wipe", "items.register", "recipes.register", "entities.register",
  "events.subscribe", "events.publish", "storage.namespace", "ui.extension",
  "assets.register",
]);

/** Validate the untrusted manifest before archive extraction or signature checks. */
export function validateMRSDescriptor(input: unknown): input is MRSModDescriptor {
  if (!isRecord(input) || input.format !== "MRS" || input.formatVersion !== 2) return false;
  if (!isString(input.id, 64) || !/^[a-z0-9][a-z0-9._-]{2,63}$/.test(input.id)) return false;
  for (const key of ["name", "author", "description", "gameApi"] as const) {
    if (!isString(input[key], key === "description" ? 2000 : 256)) return false;
  }
  if (!isSemVer(input.version) || !isSafePackagePath(input.entrypoint)) return false;
  if (input.runtime !== "mrs-wasm32-v1" || !isHash(input.contentHash)) return false;
  if (!isRecord(input.signature) || input.signature.algorithm !== "ed25519" ||
      !isString(input.signature.keyId, 128) || typeof input.signature.value !== "string" ||
      !/^[A-Za-z0-9+/=_-]{80,100}$/.test(input.signature.value)) return false;
  if (!Array.isArray(input.requestedCapabilities) ||
      input.requestedCapabilities.some(x => typeof x !== "string" || !CAPABILITIES.has(x as MRSCapability))) return false;
  if (!Array.isArray(input.dependencies) || input.dependencies.length > 128) return false;
  const dependencies = input.dependencies;
  if (dependencies.some(d => !isRecord(d) || !isString(d.id, 64) ||
      !/^[a-z0-9][a-z0-9._-]{2,63}$/.test(d.id) || !isString(d.versionRange, 128) ||
      (!isSemVer(d.versionRange) && !/^\^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(d.versionRange)) ||
      (d.optional !== undefined && typeof d.optional !== "boolean")) ||
      new Set(dependencies.map(d => (d as Record<string, unknown>).id)).size !== dependencies.length) return false;
  if (!Array.isArray(input.conflicts) || input.conflicts.length > 128 || input.conflicts.some(x => !isString(x, 64) || !/^[a-z0-9][a-z0-9._-]{2,63}$/.test(x)) ||
      new Set(input.conflicts).size !== input.conflicts.length) return false;
  if (!Array.isArray(input.loadAfter) || input.loadAfter.length > 128 || input.loadAfter.some(x => !isString(x, 64) || !/^[a-z0-9][a-z0-9._-]{2,63}$/.test(x)) ||
      new Set(input.loadAfter).size !== input.loadAfter.length) return false;
  if (!Number.isSafeInteger(input.loadPriority) || (input.loadPriority as number) < -1000 || (input.loadPriority as number) > 1000) return false;
  if (!isRecord(input.server) || typeof input.server.required !== "boolean" || !isSemVer(input.server.minimumVersion) ||
      (input.server.maximumVersion !== undefined && !isSemVer(input.server.maximumVersion))) return false;
  if (!isRecord(input.client) || typeof input.client.required !== "boolean" || typeof input.client.exactVersion !== "boolean" ||
      (input.client.packagePath !== undefined && !isSafePackagePath(input.client.packagePath)) ||
      (input.client.required && input.client.packagePath === undefined)) return false;
  const world = input.world;
  if (!isRecord(world) || !["providesCustomGenerator", "providesCustomMap", "providesPoi"].every(k => typeof world[k] === "boolean") ||
      (world.migrationId !== undefined && !isString(world.migrationId, 128))) return false;
  if (!Array.isArray(input.overrides) || input.overrides.length > 512) return false;
  return input.overrides.every(o => isRecord(o) && isString(o.key, 160) &&
    Number.isSafeInteger(o.priority) && (o.priority as number) >= -1000 && (o.priority as number) <= 1000 &&
    typeof o.requiresOwnerApproval === "boolean" && Object.prototype.hasOwnProperty.call(o, "value"));
}

const versionParts = (version: string): number[] =>
  /^\d+\.\d+\.\d+$/.test(version) ? version.split(".").map(Number) : [];

/** Intentionally supports only exact versions and simple ^major.minor.patch ranges. */
export function satisfiesMRSVersion(version: string, range: string): boolean {
  if (range === version) return true;
  const match = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range);
  if (!match) return false;
  const [major, minor, patch] = versionParts(version);
  const wanted = match.slice(1).map(Number);
  return Number.isInteger(major) && major === wanted[0] &&
    (minor > wanted[1] || (minor === wanted[1] && patch >= wanted[2]));
}

/**
 * Resolve an enabled mod set. The caller must verify archive hashes/signatures,
 * API compatibility and grants before invoking this function.
 */
export function resolveMRSModSet(installed: MRSInstalledMod[]): {
  result?: MRSResolvedModSet;
  errors: MRSActivationError[];
} {
  const errors: MRSActivationError[] = [];
  const enabled = installed.filter(x => x.enabled);
  const byId = new Map<MRSModId, MRSInstalledMod>();
  for (const item of enabled) {
    if (byId.has(item.descriptor.id)) {
      errors.push({ code: "duplicate-mod", modId: item.descriptor.id, detail: "More than one enabled package uses this ID." });
    } else byId.set(item.descriptor.id, item);
  }
  if (errors.length) return { errors };

  for (const item of enabled) {
    const mod = item.descriptor;
    for (const dependency of mod.dependencies) {
      const found = byId.get(dependency.id);
      if (!found && !dependency.optional) errors.push({ code: "missing-dependency", modId: mod.id, relatedModId: dependency.id, detail: "Required dependency is not enabled." });
      else if (found && !satisfiesMRSVersion(found.descriptor.version, dependency.versionRange)) errors.push({ code: "dependency-version", modId: mod.id, relatedModId: dependency.id, detail: "Installed dependency version does not satisfy the declared range." });
    }
    for (const conflict of mod.conflicts) if (byId.has(conflict)) errors.push({ code: "declared-conflict", modId: mod.id, relatedModId: conflict, detail: "Two enabled mods declare a conflict." });
    const approved = new Set(item.ownerGrant.capabilities);
    for (const capability of mod.requestedCapabilities) if (!approved.has(capability)) {
      errors.push({ code: "capability-not-approved", modId: mod.id, detail: `Owner has not approved capability: ${capability}` });
    }
    if (mod.client.required && !mod.client.packagePath) errors.push({ code: "client-package-required", modId: mod.id, detail: "A required client package path is missing." });
  }
  if (errors.length) return { errors };

  const indegree = new Map<MRSModId, number>();
  const edges = new Map<MRSModId, Set<MRSModId>>();
  for (const id of byId.keys()) { indegree.set(id, 0); edges.set(id, new Set()); }
  const addEdge = (before: string, after: string) => {
    if (!byId.has(before) || !byId.has(after) || before === after) return;
    const set = edges.get(before)!;
    if (!set.has(after)) { set.add(after); indegree.set(after, indegree.get(after)! + 1); }
  };
  for (const item of enabled) {
    for (const dep of item.descriptor.dependencies) if (byId.has(dep.id)) addEdge(dep.id, item.descriptor.id);
    for (const before of item.descriptor.loadAfter) addEdge(before, item.descriptor.id);
  }

  const ready = enabled.filter(x => indegree.get(x.descriptor.id) === 0)
    .sort((a,b) => a.descriptor.loadPriority - b.descriptor.loadPriority || a.descriptor.id.localeCompare(b.descriptor.id));
  const ordered: MRSInstalledMod[] = [];
  while (ready.length) {
    const next = ready.shift()!;
    ordered.push(next);
    for (const target of edges.get(next.descriptor.id)!) {
      indegree.set(target, indegree.get(target)! - 1);
      if (indegree.get(target) === 0) {
        ready.push(byId.get(target)!);
        ready.sort((a,b) => a.descriptor.loadPriority - b.descriptor.loadPriority || a.descriptor.id.localeCompare(b.descriptor.id));
      }
    }
  }
  if (ordered.length !== enabled.length) {
    const unresolved = enabled.filter(x => !ordered.some(y => y.descriptor.id === x.descriptor.id));
    return { errors: unresolved.map(x => ({ code: "dependency-cycle", modId: x.descriptor.id, detail: "Dependency/loadAfter graph contains a cycle." })) };
  }

  const effectiveCapabilities: Record<string, MRSCapability[]> = {};
  for (const item of ordered) {
    effectiveCapabilities[item.descriptor.id] = item.descriptor.requestedCapabilities
      .filter(capability => item.ownerGrant.capabilities.includes(capability));
  }
  // The host computes the canonical SHA-256 fingerprint over ordered IDs,
  // versions, archive hashes and resolved configuration; this pure contract
  // intentionally does not rely on browser crypto or Node APIs.
  const fingerprintInput = ordered.map(x => `${x.descriptor.id}@${x.descriptor.version}:${x.archiveHash}`).join("|");
  return {
    result: { ordered, modded: ordered.length > 0, fingerprintInput, effectiveCapabilities },
    errors: [],
  };
}

/** Resolve one configuration key using explicit owner-approved mod override priority. */
export function resolveMRSOverride<T>(
  baseValue: T,
  key: string,
  orderedMods: MRSInstalledMod[],
): { value: T; source: "owner" | MRSModId; rejected: MRSModId[] } {
  let value = baseValue;
  let source: "owner" | MRSModId = "owner";
  const rejected: MRSModId[] = [];
  const candidates = orderedMods.flatMap(item => item.descriptor.overrides
    .filter(override => override.key === key)
    .map(override => ({ item, override })))
    .sort((a,b) => a.override.priority - b.override.priority || a.item.descriptor.id.localeCompare(b.item.descriptor.id));
  for (const candidate of candidates) {
    const item = candidate.item;
    const capabilityByDomain: Record<string, MRSCapability> = {
      economy: "rules.override.economy",
      survival: "rules.override.survival",
      combat: "rules.override.combat",
      building: "rules.override.building",
      progression: "rules.override.progression",
      wipe: "rules.override.wipe",
    };
    const domain = key.split(".")[0];
    const required = capabilityByDomain[domain];
    const granted = !!required && item.ownerGrant.capabilities.includes(required);
    if (!granted || (candidate.override.requiresOwnerApproval && !item.ownerGrant.capabilities.includes(required!))) {
      rejected.push(item.descriptor.id);
      continue;
    }
    value = candidate.override.value as T;
    source = item.descriptor.id;
  }
  return { value, source, rejected };
}
