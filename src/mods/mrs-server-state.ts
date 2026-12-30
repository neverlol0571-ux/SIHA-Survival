import type { MRSHash, MRSInstalledMod, MRSModId, MRSResolvedModSet } from "./mrs-runtime-contract.js";
import { resolveMRSModSet } from "./mrs-runtime-contract.js";

export type MRSModOperation =
  | { kind: "install"; packageId: MRSModId; archiveHash: MRSHash }
  | { kind: "update"; packageId: MRSModId; archiveHash: MRSHash }
  | { kind: "enable"; packageId: MRSModId }
  | { kind: "disable"; packageId: MRSModId }
  | { kind: "remove"; packageId: MRSModId };

export type MRSServerModState = {
  schemaVersion: 1;
  revision: number;
  activeSetFingerprint: MRSHash | null;
  worldSchemaVersion: number;
  installed: MRSInstalledMod[];
  /** Exact package descriptors for the last successfully activated runtime. */
  activeInstalled: MRSInstalledMod[];
  pendingRestart: boolean;
  lastChangedAt: string | null;
};

export type MRSChangePlan = {
  accepted: boolean;
  reason?: "owner-required" | "package-not-found" | "package-already-installed" |
    "dependency-still-required" | "activation-invalid" | "migration-required" |
    "invalid-state";
  detail?: string;
  nextState?: MRSServerModState;
  resolved?: MRSResolvedModSet;
  requiresWorldMigration: boolean;
  requiresRestart: boolean;
};

/**
 * Plans an owner-authorized change without mutating persisted state.
 * The caller must persist the plan atomically and perform activation at a
 * simulation boundary after a backup has completed.
 */
export function planMRSModChange(
  current: MRSServerModState,
  operation: MRSModOperation,
  actorIsOwner: boolean,
  nowIso: string,
  validatedCandidate?: MRSInstalledMod,
): MRSChangePlan {
  const fail = (reason: NonNullable<MRSChangePlan["reason"]>, detail: string): MRSChangePlan => ({
    accepted: false, reason, detail, requiresWorldMigration: false, requiresRestart: false,
  });
  if (!actorIsOwner) return fail("owner-required", "Only the server owner may change installed mods.");
  if (current.schemaVersion !== 1 || !Number.isSafeInteger(current.revision) || current.revision < 0 ||
      !Number.isSafeInteger(current.worldSchemaVersion) || current.worldSchemaVersion < 1 ||
      !Array.isArray(current.installed) || !Array.isArray(current.activeInstalled)) return fail("invalid-state", "Persisted mod state is malformed.");

  const installed = current.installed.map(item => ({ ...item }));
  let index = installed.findIndex(item => item.descriptor.id === operation.packageId);
  let requiresWorldMigration = false;
  let migrationId: string | undefined;

  if (operation.kind === "install") {
    if (index >= 0) return fail("package-already-installed", "This package ID is already installed; use update workflow.");
    if (!validatedCandidate || validatedCandidate.descriptor.id !== operation.packageId ||
        validatedCandidate.archiveHash !== operation.archiveHash || validatedCandidate.enabled) {
      return fail("package-not-found", "A matching, validated, disabled package candidate from quarantine is required.");
    }
    installed.push(validatedCandidate);
    index = installed.length - 1;
    migrationId = validatedCandidate.descriptor.world.migrationId;
    requiresWorldMigration = validatedCandidate.descriptor.world.providesCustomGenerator ||
      validatedCandidate.descriptor.world.providesCustomMap || validatedCandidate.descriptor.world.providesPoi ||
      validatedCandidate.descriptor.overrides.length > 0;
  }

  if (operation.kind === "update") {
    if (index < 0) return fail("package-not-found", "The package to update is not installed.");
    const previous = installed[index];
    if (!validatedCandidate || validatedCandidate.descriptor.id !== operation.packageId ||
        validatedCandidate.archiveHash !== operation.archiveHash || validatedCandidate.enabled) {
      return fail("package-not-found", "A matching, validated update candidate from quarantine is required.");
    }
    migrationId = validatedCandidate.descriptor.world.migrationId;
    const worldSensitive = (item: MRSInstalledMod) => item.descriptor.world.providesCustomGenerator ||
      item.descriptor.world.providesCustomMap || item.descriptor.world.providesPoi || item.descriptor.overrides.length > 0;
    requiresWorldMigration = worldSensitive(previous) || worldSensitive(validatedCandidate);
    installed[index] = { ...validatedCandidate, enabled: previous.enabled };
  }

  if (index < 0) return fail("package-not-found", "The requested package is not installed.");

  if (operation.kind === "enable") {
    const target = installed[index];
    migrationId = target.descriptor.world.migrationId;
    requiresWorldMigration = target.descriptor.world.providesCustomGenerator ||
      target.descriptor.world.providesCustomMap || target.descriptor.world.providesPoi ||
      target.descriptor.overrides.length > 0;
    installed[index] = { ...target, enabled: true };
  }
  if (operation.kind === "disable" || operation.kind === "remove") {
    const target = installed[index];
    const dependents = installed.filter(item => item.enabled && item.descriptor.dependencies.some(dep =>
      dep.id === target.descriptor.id && !dep.optional));
    if (dependents.length) return fail("dependency-still-required",
      `Cannot change ${target.descriptor.id}; enabled dependents require it: ${dependents.map(x => x.descriptor.id).join(", ")}.`);
    migrationId = target.descriptor.world.migrationId;
    requiresWorldMigration = target.descriptor.world.providesCustomGenerator ||
      target.descriptor.world.providesCustomMap || target.descriptor.world.providesPoi ||
      target.descriptor.overrides.length > 0;
    if (operation.kind === "disable") installed[index] = { ...target, enabled: false };
    else installed.splice(index, 1);
  }

  if (requiresWorldMigration && !migrationId) {
    return fail("migration-required", "This change affects world content or rules and needs an explicit, validated migration or a fresh world.");
  }

  const resolution = resolveMRSModSet(installed);
  if (!resolution.result) return fail("activation-invalid",
    resolution.errors.map(error => `${error.code}: ${error.modId} ${error.detail}`).join(" "));
  if (requiresWorldMigration && !migrationId) {
    return fail("migration-required", "This change affects world content or rules and needs an explicit, validated migration or a fresh world.");
  }

  const nextState: MRSServerModState = {
    ...current,
    revision: current.revision + 1,
    installed,
    pendingRestart: true,
    lastChangedAt: nowIso,
  };
  return {
    accepted: true,
    nextState,
    resolved: resolution.result,
    requiresWorldMigration,
    requiresRestart: true,
  };
}
