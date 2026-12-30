import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import type { MRSInstalledMod, MRSResolvedModSet } from "../../src/mods/mrs-runtime-contract.js";
import type {
  MRSActiveRuntime,
  MRSPreparedRuntime,
  MRSRuntimeHost,
} from "./mrs-activation.js";
import { MRSWorkerSupervisor, type MRSWorkerProcess } from "./mrs-worker-supervisor.js";

type PreparedSet = {
  opaqueId: string;
  lobbyId: string;
  fingerprint: string;
  workers: Array<{ mod: MRSInstalledMod; worker: MRSWorkerProcess; moduleSha256: string }>;
};

export type MRSWasmtimeRuntimeOptions = {
  storageRoot: string;
  supervisor: MRSWorkerSupervisor;
  /**
   * Must swap the complete ordered set while the authoritative simulation owns
   * the lobby tick boundary. No default/no-op implementation is provided.
   */
  activateAtBoundary: (lobbyId: string, previous: MRSActiveRuntime | null, next: MRSActiveRuntime | null) => Promise<void>;
};

/**
 * Concrete bridge from the MRS activation transaction to isolated Wasmtime
 * processes. It deliberately does not mutate SimulationWorld: dispatch output
 * is returned to the authoritative tick coordinator for gateway validation.
 */
export class MRSWasmtimeRuntime implements MRSRuntimeHost {
  private readonly prepared = new Map<string, PreparedSet>();
  private readonly active = new Map<string, PreparedSet>();
  private readonly runtimeSets = new Map<string, PreparedSet>();

  constructor(private readonly options: MRSWasmtimeRuntimeOptions) {
    if (!path.isAbsolute(options.storageRoot)) throw new Error("MRS storage root must be absolute.");
  }

  async getActive(lobbyId: string): Promise<MRSActiveRuntime | null> {
    const current = this.active.get(lobbyId);
    return current ? { fingerprint: current.fingerprint, opaqueId: current.opaqueId } : null;
  }

  async prepare(input: {
    lobbyId: string;
    modSet: MRSResolvedModSet;
    storageRoot: string;
    limits: { memoryBytes: number; fuelPerTick: number; outputBytesPerTick: number; wallClockMsPerTick: number };
  }): Promise<MRSPreparedRuntime> {
    if (path.resolve(input.storageRoot) !== path.resolve(this.options.storageRoot)) {
      throw new Error("MRS activation storage root does not match the runtime's private root.");
    }
    const opaqueId = randomUUID();
    const fingerprint = createHash("sha256")
      .update("MRS-ACTIVE-SET-V2\n" + input.modSet.fingerprintInput, "utf8")
      .digest("hex");
    const workers: PreparedSet["workers"] = [];
    const candidate: PreparedSet = { opaqueId, lobbyId: input.lobbyId, fingerprint, workers };
    this.prepared.set(opaqueId, candidate);
    this.runtimeSets.set(opaqueId, candidate);
    try {
      for (const mod of input.modSet.ordered) {
        const packageRoot = path.resolve(
          this.options.storageRoot,
          "packages",
          mod.descriptor.id,
          mod.descriptor.version + "-" + mod.archiveHash.slice(7, 23),
        );
        const modulePath = path.resolve(packageRoot, "content", ...mod.descriptor.entrypoint.split("/"));
        if (!modulePath.startsWith(packageRoot + path.sep)) throw new Error("MRS entrypoint escaped its package directory.");
        const [rootReal, moduleReal, fileInfo] = await Promise.all([
          realpath(this.options.storageRoot),
          realpath(modulePath),
          lstat(modulePath),
        ]);
        if (!fileInfo.isFile() || fileInfo.isSymbolicLink() || !moduleReal.startsWith(rootReal + path.sep)) {
          throw new Error("MRS entrypoint is not a regular file inside private package storage.");
        }
        const moduleBytes = await readFile(moduleReal);
        if (moduleBytes.byteLength === 0 || moduleBytes.byteLength > 32 * 1024 * 1024) {
          throw new Error("MRS WASM entrypoint exceeds the module size limit.");
        }
        const moduleSha256 = createHash("sha256").update(moduleBytes).digest("hex");
        const worker = this.options.supervisor.getOrCreate({
          serverId: input.lobbyId,
          modId: mod.descriptor.id,
          moduleSha256,
        });
        workers.push({ mod, worker, moduleSha256 });
        const identity = {
          server_id: input.lobbyId,
          mod_id: mod.descriptor.id,
          module_sha256: moduleSha256,
          api: "mrs-wasm32-v1",
          capabilities: input.modSet.effectiveCapabilities[mod.descriptor.id] ?? [],
        };
        await worker.request("validate", { module_path: moduleReal });
        await worker.request("prepare", { module_path: moduleReal });
        await worker.request("dispatch", {
          operation_id: 1,
          input: { lifecycle: "initialize", context: identity },
        });
      }
      return { opaqueId };
    } catch (error) {
      this.prepared.delete(opaqueId);
      this.runtimeSets.delete(opaqueId);
      await Promise.all(workers.map(({ mod }) => this.options.supervisor.stopVersion(input.lobbyId, mod.descriptor.id, workers.find(w => w.mod.descriptor.id === mod.descriptor.id)!.moduleSha256)));
      throw error;
    }
  }

  async activateAtSimulationBoundary(lobbyId: string, prepared: MRSPreparedRuntime): Promise<MRSActiveRuntime> {
    const candidate = this.prepared.get(prepared.opaqueId);
    if (!candidate || candidate.lobbyId !== lobbyId) throw new Error("Unknown or foreign prepared MRS runtime.");
    const previous = await this.getActive(lobbyId);
    const next: MRSActiveRuntime = { fingerprint: candidate.fingerprint, opaqueId: candidate.opaqueId };
    await this.options.activateAtBoundary(lobbyId, previous, next);
    this.active.set(lobbyId, candidate);
    this.prepared.delete(candidate.opaqueId);
    return next;
  }

  async restorePrevious(
    lobbyId: string,
    previous: MRSActiveRuntime | null,
    previousMods: MRSInstalledMod[],
    storageRoot: string,
    _pendingStateRevision: number,
  ): Promise<void> {
    if (path.resolve(storageRoot) !== path.resolve(this.options.storageRoot)) {
      throw new Error("MRS rollback storage root mismatch.");
    }
    const current = await this.getActive(lobbyId);
    if (!previous) {
      await this.options.activateAtBoundary(lobbyId, current, null);
      const active = this.active.get(lobbyId);
      if (active) await Promise.all(active.workers.map(({ mod }) => this.options.supervisor.stop(lobbyId, mod.descriptor.id)));
      this.active.delete(lobbyId);
      return;
    }
    const prior = this.runtimeSets.get(previous.opaqueId);
    if (!prior || prior.opaqueId !== previous.opaqueId) {
      throw new Error("Previous MRS runtime is no longer retained; rollback requires a fresh prepared set.");
    }
    if (prior.workers.length !== previousMods.length ||
        prior.workers.some((worker, index) => worker.mod.descriptor.id !== previousMods[index]?.descriptor.id)) {
      throw new Error("Previous MRS runtime does not match the durable active package set.");
    }
    await this.options.activateAtBoundary(lobbyId, current, previous);
    const displaced = this.active.get(lobbyId);
    this.active.set(lobbyId, prior);
    if (displaced && displaced.opaqueId !== prior.opaqueId) {
      const retained = new Set(prior.workers.map(item => item.mod.descriptor.id + "/" + item.moduleSha256));
      await Promise.all(displaced.workers
        .filter(item => !retained.has(item.mod.descriptor.id + "/" + item.moduleSha256))
        .map(item => this.options.supervisor.stopVersion(lobbyId, item.mod.descriptor.id, item.moduleSha256)));
      this.runtimeSets.delete(displaced.opaqueId);
    }
  }

  async discardPrepared(prepared: MRSPreparedRuntime): Promise<void> {
    const candidate = this.prepared.get(prepared.opaqueId);
    if (!candidate) return;
    this.prepared.delete(prepared.opaqueId);
    this.runtimeSets.delete(prepared.opaqueId);
    await Promise.all(candidate.workers.map(({ mod }) =>
      this.options.supervisor.stopVersion(candidate.lobbyId, mod.descriptor.id, candidate.workers.find(w => w.mod.descriptor.id === mod.descriptor.id)!.moduleSha256)));
  }

  /** Run operation 2 once per active mod in deterministic resolved order. */
  async dispatchTick(lobbyId: string, tickContext: unknown): Promise<Array<{ modId: string; ok: true; output: unknown } | { modId: string; ok: false; error: string }>> {
    const runtime = this.active.get(lobbyId);
    if (!runtime) return [];
    const results: Array<{ modId: string; ok: true; output: unknown } | { modId: string; ok: false; error: string }> = [];
    for (const entry of runtime.workers) {
      try {
        const output = await entry.worker.request("dispatch", {
          operation_id: 2,
          input: tickContext,
        });
        results.push({ modId: entry.mod.descriptor.id, ok: true, output });
      } catch (error) {
        results.push({
          modId: entry.mod.descriptor.id,
          ok: false,
          error: (error instanceof Error ? error.message : "MRS worker failed").slice(0, 512),
        });
      }
    }
    return results;
  }

  async stopLobby(lobbyId: string): Promise<void> {
    const current = this.active.get(lobbyId);
    const prepared = [...this.prepared.values()].filter(item => item.lobbyId === lobbyId);
    this.active.delete(lobbyId);
    for (const item of prepared) { this.prepared.delete(item.opaqueId); this.runtimeSets.delete(item.opaqueId); }
    if (current) this.runtimeSets.delete(current.opaqueId);
    await this.options.supervisor.stopServer(lobbyId);
    void current;
  }
}
