import { createHash } from "node:crypto";
import type { MRSInstalledMod } from "../../src/mods/mrs-runtime-contract";

export type MRSClientPackageRequirement = {
  id: string;
  version: string;
  archiveHash: string;
};

export type MRSClientPackageReport = {
  id: string;
  version: string;
  archiveHash: string;
};

export type MRSClientCompatibility =
  | { compatible: true; required: MRSClientPackageRequirement[]; fingerprint: string }
  | { compatible: false; code: "MISSING_CLIENT_PACKAGE" | "CLIENT_PACKAGE_VERSION_MISMATCH" | "UNEXPECTED_CLIENT_PACKAGE"; required: MRSClientPackageRequirement[]; missing: string[]; mismatched: string[]; unexpected: string[]; fingerprint: string };

const HASH = /^sha256:[a-f0-9]{64}$/;

export function createMRSClientRequirements(activeMods: MRSInstalledMod[]): {
  required: MRSClientPackageRequirement[];
  fingerprint: string;
} {
  const required = activeMods
    .filter(mod => mod.descriptor.client.required)
    .map(mod => ({
      id: mod.descriptor.id,
      version: mod.descriptor.version,
      archiveHash: mod.archiveHash,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const canonical = JSON.stringify(required.map(item => [item.id, item.version, item.archiveHash]));
  const fingerprint = "sha256:" + createHash("sha256").update(canonical, "utf8").digest("hex");
  return { required, fingerprint };
}

/** Strict join-time check. Client reports are data, never trusted as mod code. */
export function checkMRSClientCompatibility(
  activeMods: MRSInstalledMod[],
  report: unknown,
): MRSClientCompatibility {
  const { required, fingerprint } = createMRSClientRequirements(activeMods);
  if (!Array.isArray(report) || report.length > 512) {
    return { compatible: false, code: "MISSING_CLIENT_PACKAGE", required, missing: required.map(x => x.id), mismatched: [], unexpected: [], fingerprint };
  }

  const supplied = new Map<string, MRSClientPackageReport>();
  for (const item of report) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { compatible: false, code: "MISSING_CLIENT_PACKAGE", required, missing: required.map(x => x.id), mismatched: [], unexpected: [], fingerprint };
    }
    const value = item as Record<string, unknown>;
    if (typeof value.id !== "string" || !/^[a-z0-9][a-z0-9._-]{2,63}$/.test(value.id) ||
        typeof value.version !== "string" || !/^\d+\.\d+\.\d+$/.test(value.version) ||
        typeof value.archiveHash !== "string" || !HASH.test(value.archiveHash) || supplied.has(value.id)) {
      return { compatible: false, code: "MISSING_CLIENT_PACKAGE", required, missing: required.map(x => x.id), mismatched: [], unexpected: [], fingerprint };
    }
    supplied.set(value.id, { id: value.id, version: value.version, archiveHash: value.archiveHash });
  }

  const missing: string[] = [];
  const mismatched: string[] = [];
  for (const expected of required) {
    const actual = supplied.get(expected.id);
    if (!actual) missing.push(expected.id);
    else if (actual.version !== expected.version || actual.archiveHash !== expected.archiveHash) mismatched.push(expected.id);
  }
  const requiredIds = new Set(required.map(x => x.id));
  const unexpected = [...supplied.keys()].filter(id => !requiredIds.has(id)).sort();
  if (missing.length) return { compatible: false, code: "MISSING_CLIENT_PACKAGE", required, missing, mismatched, unexpected, fingerprint };
  if (mismatched.length) return { compatible: false, code: "CLIENT_PACKAGE_VERSION_MISMATCH", required, missing, mismatched, unexpected, fingerprint };
  if (unexpected.length) return { compatible: false, code: "UNEXPECTED_CLIENT_PACKAGE", required, missing, mismatched, unexpected, fingerprint };
  return { compatible: true, required, fingerprint };
}
