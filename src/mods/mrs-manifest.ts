/** @deprecated Import the MRS v2 runtime contract directly. */
export {
  validateMRSDescriptor as validateMRSManifest,
  validateMRSDescriptor,
  resolveMRSModSet,
  resolveMRSOverride,
  satisfiesMRSVersion,
} from "./mrs-runtime-contract.js";
export type {
  MRSModDescriptor as MRSModManifest,
  MRSModDescriptor,
  MRSModDependency,
  MRSCapability,
  MRSInstalledMod,
  MRSOwnerGrant,
  MRSResolvedModSet,
} from "./mrs-runtime-contract.js";
