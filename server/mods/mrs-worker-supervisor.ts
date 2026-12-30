import { randomUUID } from "node:crypto";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import {
  encodeMRSWorkerRequest,
  MRSWorkerFrameDecoder,
  type MRSWorkerOperation,
  type MRSWorkerRequest,
  type MRSWorkerResponse,
} from "./mrs-worker-protocol.js";

export type MRSWorkerIdentity = {
  serverId: string;
  modId: string;
  moduleSha256: string;
};

export type MRSWorkerSupervisorOptions = {
  executablePath: string;
  privateWorkingDirectory: string;
  moduleRoot: string;
  requestTimeoutMs?: number;
  operationTimeoutsMs?: Partial<Record<MRSWorkerOperation, number>>;
  shutdownGraceMs?: number;
  maxStderrBytes?: number;
};

export class MRSWorkerFailure extends Error {
  constructor(
    message: string,
    readonly code: "WORKER_START_FAILED" | "WORKER_EXITED" | "WORKER_TIMEOUT" |
      "WORKER_PROTOCOL_ERROR" | "WORKER_REJECTED" | "WORKER_BACKPRESSURE",
  ) {
    super(message);
    this.name = "MRSWorkerFailure";
  }
}

/**
 * Owns one isolated worker process for one server/mod identity.
 * Requests are serialized: one mod cannot reorder its own lifecycle/tick calls.
 * Any timeout, malformed frame, identity mismatch or unexpected exit poisons
 * the process; callers must discard it and fail the current tick closed.
 */
export class MRSWorkerProcess {
  private child: ChildProcessWithoutNullStreams | null = null;
  private decoder = new MRSWorkerFrameDecoder<MRSWorkerResponse>("response");
  private queue: Promise<unknown> = Promise.resolve();
  private poisoned: MRSWorkerFailure | null = null;
  private stderrBytes = 0;
  private stderrTail = "";
  private readonly timeoutMs: number;
  private readonly operationTimeoutsMs: Partial<Record<MRSWorkerOperation, number>>;
  private readonly shutdownGraceMs: number;
  private readonly maxStderrBytes: number;

  constructor(
    readonly identity: MRSWorkerIdentity,
    private readonly options: MRSWorkerSupervisorOptions,
  ) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(identity.serverId) ||
        !/^[a-z0-9][a-z0-9._-]{2,95}$/.test(identity.modId) ||
        !/^[0-9a-f]{64}$/i.test(identity.moduleSha256)) {
      throw new Error("Invalid MRS worker identity.");
    }
    if (!path.isAbsolute(options.executablePath) || !path.isAbsolute(options.privateWorkingDirectory) || !path.isAbsolute(options.moduleRoot)) {
      throw new Error("MRS worker executable and private working directory must be absolute paths.");
    }
    this.timeoutMs = options.requestTimeoutMs ?? 250;
    this.operationTimeoutsMs = options.operationTimeoutsMs ?? { validate: 10_000, prepare: 30_000, dispatch: 20, shutdown: 1_000 };
    this.shutdownGraceMs = options.shutdownGraceMs ?? 1_000;
    this.maxStderrBytes = options.maxStderrBytes ?? 16 * 1024;
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 10 || this.timeoutMs > 30_000 ||
        Object.values(this.operationTimeoutsMs).some(value => value !== undefined && (!Number.isInteger(value) || value < 10 || value > 60_000)) ||
        !Number.isInteger(this.shutdownGraceMs) || this.shutdownGraceMs < 50 || this.shutdownGraceMs > 10_000 ||
        !Number.isInteger(this.maxStderrBytes) || this.maxStderrBytes < 0 || this.maxStderrBytes > 256 * 1024) {
      throw new Error("Invalid MRS worker process limits.");
    }
  }

  get isRunning(): boolean {
    return this.child !== null && this.child.exitCode === null && this.child.signalCode === null && !this.poisoned;
  }

  get diagnosticStderrTail(): string {
    return this.stderrTail;
  }

  start(): void {
    if (this.child) {
      if (this.isRunning) return;
      throw this.poisoned ?? new MRSWorkerFailure("MRS worker cannot be restarted in place.", "WORKER_EXITED");
    }
    const child = spawn(this.options.executablePath, ["worker", this.options.moduleRoot], {
      cwd: this.options.privateWorkingDirectory,
      env: {
        PATH: process.env.PATH ?? "",
        LANG: "C",
        LC_ALL: "C",
        MRS_WORKER_MODE: "1",
      },
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
      windowsHide: true,
    });
    this.child = child;
    child.stdout.on("data", chunk => this.onStdout(chunk));
    child.stderr.on("data", chunk => {
      const text = Buffer.from(chunk).toString("utf8");
      this.stderrBytes += Buffer.byteLength(text);
      this.stderrTail = this.maxStderrBytes === 0 ? "" : (this.stderrTail + text).slice(-this.maxStderrBytes);
      if (this.stderrBytes > this.maxStderrBytes) {
        this.poison(new MRSWorkerFailure("MRS worker exceeded its diagnostic output budget.", "WORKER_BACKPRESSURE"));
      }
    });
    child.on("error", error => this.poison(new MRSWorkerFailure("MRS worker process error: " + error.message, "WORKER_START_FAILED")));
    child.on("close", (code, signal) => {
      if (!this.poisoned && code !== 0) {
        this.poison(new MRSWorkerFailure("MRS worker exited unexpectedly (" + String(code) + "/" + String(signal) + ").", "WORKER_EXITED"));
      } else if (!this.poisoned && code === 0 && this.child?.stdin.writable) {
        this.poison(new MRSWorkerFailure("MRS worker exited while still assigned.", "WORKER_EXITED"));
      }
    });
  }

  request(operation: MRSWorkerOperation, payload: unknown): Promise<unknown> {
    const run = this.queue.then(() => this.requestOne(operation, payload));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private requestOne(operation: MRSWorkerOperation, payload: unknown): Promise<unknown> {
    if (this.poisoned) return Promise.reject(this.poisoned);
    if (!this.child) {
      try { this.start(); } catch (error) { return Promise.reject(error); }
    }
    const child = this.child!;
    if (child.exitCode !== null || child.signalCode !== null || !child.stdin.writable) {
      return Promise.reject(new MRSWorkerFailure("MRS worker is not writable.", "WORKER_EXITED"));
    }
    const request: MRSWorkerRequest = {
      protocol: "mrs-worker-ipc-v1",
      requestId: randomUUID(),
      operation,
      serverId: this.identity.serverId,
      modId: this.identity.modId,
      expectedModuleSha256: this.identity.moduleSha256,
      payload,
    };
    let frame: Uint8Array;
    try { frame = encodeMRSWorkerRequest(request); }
    catch (error) { return Promise.reject(error); }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const failure = new MRSWorkerFailure("MRS worker request exceeded its deadline.", "WORKER_TIMEOUT");
        this.poison(failure);
        reject(failure);
      }, this.operationTimeoutsMs[operation] ?? this.timeoutMs);
      const onResponse = (response: MRSWorkerResponse): void => {
        if (response.requestId !== request.requestId) {
          const failure = new MRSWorkerFailure("MRS worker response correlation mismatch.", "WORKER_PROTOCOL_ERROR");
          this.poison(failure);
          clearTimeout(timer);
          reject(failure);
          return;
        }
        clearTimeout(timer);
        if (!response.ok) {
          reject(new MRSWorkerFailure(
            response.error?.message ?? "MRS worker rejected the request.",
            "WORKER_REJECTED",
          ));
        } else {
          resolve(response.result);
        }
      };
      this.responseHandler = onResponse;
      try {
        child.stdin.write(Buffer.from(frame), error => {
          if (error) {
            clearTimeout(timer);
            const failure = new MRSWorkerFailure("Could not write to MRS worker stdin.", "WORKER_BACKPRESSURE");
            this.poison(failure);
            reject(failure);
          }
        });
      } catch {
        clearTimeout(timer);
        const failure = new MRSWorkerFailure("MRS worker stdin write failed.", "WORKER_BACKPRESSURE");
        this.poison(failure);
        reject(failure);
      }
    });
  }

  private responseHandler: ((response: MRSWorkerResponse) => void) | null = null;

  private onStdout(chunk: Buffer): void {
    if (this.poisoned) return;
    try {
      const responses = this.decoder.push(new Uint8Array(chunk));
      for (const response of responses) {
        if (!this.responseHandler) throw new Error("unsolicited worker response");
        const handler = this.responseHandler;
        this.responseHandler = null;
        handler(response);
      }
    } catch (error) {
      this.poison(new MRSWorkerFailure("Invalid MRS worker IPC stream: " + String(error), "WORKER_PROTOCOL_ERROR"));
    }
  }

  private poison(failure: MRSWorkerFailure): void {
    if (this.poisoned) return;
    this.poisoned = failure;
    const child = this.child;
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }

  async shutdown(): Promise<void> {
    await this.queue.catch(() => undefined);
    if (!this.child) return;
    if (this.poisoned) {
      this.child.kill("SIGKILL");
      return;
    }
    try {
      await this.request("shutdown", { reason: "supervisor_shutdown" });
    } catch {
      this.poison(new MRSWorkerFailure("MRS worker did not shut down cleanly.", "WORKER_EXITED"));
    }
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    child.stdin.end();
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, this.shutdownGraceMs);
      child.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

export class MRSWorkerSupervisor {
  private readonly workers = new Map<string, MRSWorkerProcess>();

  constructor(private readonly options: MRSWorkerSupervisorOptions) {}

  getOrCreate(identity: MRSWorkerIdentity): MRSWorkerProcess {
    const key = identity.serverId + "/" + identity.modId + "/" + identity.moduleSha256;
    const existing = this.workers.get(key);
    if (existing && existing.isRunning) {
      if (existing.identity.moduleSha256 !== identity.moduleSha256) {
        throw new MRSWorkerFailure("Module hash changed; replace the worker at a controlled activation boundary.", "WORKER_PROTOCOL_ERROR");
      }
      return existing;
    }
    if (existing) this.workers.delete(key);
    const worker = new MRSWorkerProcess(identity, this.options);
    this.workers.set(key, worker);
    return worker;
  }

  async stopVersion(serverId: string, modId: string, moduleSha256: string): Promise<void> {
    const key = serverId + "/" + modId + "/" + moduleSha256;
    const worker = this.workers.get(key);
    if (!worker) return;
    this.workers.delete(key);
    await worker.shutdown();
  }

  async stop(serverId: string, modId: string): Promise<void> {
    const prefix = serverId + "/" + modId + "/";
    const entries = [...this.workers.entries()].filter(([key]) => key.startsWith(prefix));
    for (const [key] of entries) this.workers.delete(key);
    await Promise.all(entries.map(([, worker]) => worker.shutdown()));
  }

  async stopServer(serverId: string): Promise<void> {
    const entries = [...this.workers.entries()].filter(([key]) => key.startsWith(serverId + "/"));
    for (const [key] of entries) this.workers.delete(key);
    await Promise.all(entries.map(([, worker]) => worker.shutdown()));
  }

  async stopAll(): Promise<void> {
    const workers = [...this.workers.values()];
    this.workers.clear();
    await Promise.all(workers.map(worker => worker.shutdown()));
  }
}
