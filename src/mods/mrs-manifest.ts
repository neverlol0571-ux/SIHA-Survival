/** Public contract for MineReal_Studio .MRS server mods. Runtime execution stays server-side. */
export type MRSModManifest = {
  format: "MRS";
  formatVersion: 1;
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  gameApi: string;
  entrypoint: string;
  permissions: Array<"world.read"|"world.write"|"rules.override"|"map.register"|"poi.register"|"items.register"|"recipes.register"|"entities.register"|"events.subscribe"|"storage.namespace">;
  contributions: {
    maps?: string[];
    pointsOfInterest?: string[];
    mechanics?: string[];
    ruleOverrides?: string[];
    assets?: string[];
  };
  dependencies?: Array<{ id: string; versionRange: string }>;
  conflicts?: string[];
  clientPackage?: string;
  signature?: string;
};

const allowedPermissions = new Set(["world.read","world.write","rules.override","map.register","poi.register","items.register","recipes.register","entities.register","events.subscribe","storage.namespace"]);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Structural validation only; signature, compatibility and permission approval are server runtime checks. */
export function validateMRSManifest(value: unknown): value is MRSModManifest {
  if (!isObject(value) || value.format !== "MRS" || value.formatVersion !== 1) return false;
  for (const key of ["id","name","version","author","description","gameApi","entrypoint"]) {
    if (typeof value[key] !== "string" || !(value[key] as string).trim() || (value[key] as string).length > 160) return false;
  }
  if (!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(value.id as string)) return false;
  if (!Array.isArray(value.permissions) || value.permissions.some(p => typeof p !== "string" || !allowedPermissions.has(p))) return false;
  if (!isObject(value.contributions)) return false;
  for (const key of ["maps","pointsOfInterest","mechanics","ruleOverrides","assets"]) {
    const list = value.contributions[key];
    if (list !== undefined && (!Array.isArray(list) || list.length > 500 || list.some(x => typeof x !== "string" || x.length > 240))) return false;
  }
  return true;
}
