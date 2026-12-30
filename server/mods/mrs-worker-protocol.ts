/**
 * Bounded, transport-neutral framing for the out-of-process MRS Wasmtime worker.
 *
 * Frame: uint32 big-endian byte length followed by exactly that many UTF-8 JSON bytes.
 * This module does not spawn a process or claim that a runtime is available.
 */
export const MRS_WORKER_PROTOCOL = "mrs-worker-ipc-v1" as const;
export const MRS_WORKER_MAX_FRAME_BYTES = 2 * 1024 * 1024;
export const MRS_WORKER_HEADER_BYTES = 4;

export type MRSWorkerOperation = "validate" | "prepare" | "dispatch" | "shutdown";

export type MRSWorkerRequest = {
  protocol: typeof MRS_WORKER_PROTOCOL;
  requestId: string;
  operation: MRSWorkerOperation;
  serverId: string;
  modId: string;
  expectedModuleSha256: string;
  payload: unknown;
};

export type MRSWorkerResponse = {
  protocol: typeof MRS_WORKER_PROTOCOL;
  requestId: string;
  ok: boolean;
  result?: unknown;
  error?: { code: string; message: string };
};

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === allowed.length && keys.every(key => allowed.includes(key));
}

function assertRequest(value: unknown): asserts value is MRSWorkerRequest {
  if (!isRecord(value) ||
      !hasExactKeys(value, ["protocol", "requestId", "operation", "serverId", "modId", "expectedModuleSha256", "payload"]) ||
      value.protocol !== MRS_WORKER_PROTOCOL ||
      typeof value.requestId !== "string" || !UUID.test(value.requestId) ||
      !["validate", "prepare", "dispatch", "shutdown"].includes(String(value.operation)) ||
      typeof value.serverId !== "string" || !UUID.test(value.serverId) ||
      typeof value.modId !== "string" || !/^[a-z0-9][a-z0-9._-]{2,95}$/.test(value.modId) ||
      typeof value.expectedModuleSha256 !== "string" || !SHA256.test(value.expectedModuleSha256) ||
      !("payload" in value)) {
    throw new Error("invalid MRS worker request envelope");
  }
}

function assertResponse(value: unknown): asserts value is MRSWorkerResponse {
  if (!isRecord(value) ||
      !hasExactKeys(value, value.ok === true ? ["protocol", "requestId", "ok", "result"] : ["protocol", "requestId", "ok", "error"]) ||
      value.protocol !== MRS_WORKER_PROTOCOL ||
      typeof value.requestId !== "string" || !UUID.test(value.requestId) ||
      typeof value.ok !== "boolean" ||
      (value.ok && !("result" in value)) ||
      (!value.ok && (!isRecord(value.error) ||
        !hasExactKeys(value.error, ["code", "message"]) ||
        typeof value.error.code !== "string" ||
        typeof value.error.message !== "string" ||
        value.error.message.length > 512))) {
    throw new Error("invalid MRS worker response envelope");
  }
}

function frame(value: unknown, validate: (input: unknown) => void): Uint8Array {
  validate(value);
  const body = encoder.encode(JSON.stringify(value));
  if (body.byteLength === 0 || body.byteLength > MRS_WORKER_MAX_FRAME_BYTES) {
    throw new Error("MRS worker frame exceeds the configured limit");
  }
  const output = new Uint8Array(MRS_WORKER_HEADER_BYTES + body.byteLength);
  new DataView(output.buffer).setUint32(0, body.byteLength, false);
  output.set(body, MRS_WORKER_HEADER_BYTES);
  return output;
}

export function encodeMRSWorkerRequest(value: MRSWorkerRequest): Uint8Array {
  return frame(value, assertRequest);
}

export function encodeMRSWorkerResponse(value: MRSWorkerResponse): Uint8Array {
  return frame(value, assertResponse);
}

/** Incremental decoder; callers must close the channel on any thrown error. */
export class MRSWorkerFrameDecoder<T extends MRSWorkerRequest | MRSWorkerResponse> {
  private pending = new Uint8Array(0);
  private readonly validate: (value: unknown) => asserts value is T;

  constructor(kind: "request" | "response") {
    this.validate = (kind === "request" ? assertRequest : assertResponse) as (value: unknown) => asserts value is T;
  }

  push(chunk: Uint8Array): T[] {
    if (!(chunk instanceof Uint8Array) || chunk.byteLength === 0) return [];
    if (this.pending.byteLength + chunk.byteLength > MRS_WORKER_MAX_FRAME_BYTES + MRS_WORKER_HEADER_BYTES) {
      throw new Error("MRS worker receive buffer limit exceeded");
    }
    const joined = new Uint8Array(this.pending.byteLength + chunk.byteLength);
    joined.set(this.pending);
    joined.set(chunk, this.pending.byteLength);
    this.pending = joined;

    const messages: T[] = [];
    let offset = 0;
    while (this.pending.byteLength - offset >= MRS_WORKER_HEADER_BYTES) {
      const length = new DataView(this.pending.buffer, this.pending.byteOffset + offset, 4).getUint32(0, false);
      if (length === 0 || length > MRS_WORKER_MAX_FRAME_BYTES) {
        throw new Error("invalid MRS worker frame length");
      }
      const end = offset + MRS_WORKER_HEADER_BYTES + length;
      if (end > this.pending.byteLength) break;
      const bytes = this.pending.subarray(offset + MRS_WORKER_HEADER_BYTES, end);
      let value: unknown;
      try {
        value = JSON.parse(decoder.decode(bytes));
      } catch {
        throw new Error("invalid UTF-8 or JSON in MRS worker frame");
      }
      this.validate(value);
      messages.push(value);
      offset = end;
    }
    this.pending = this.pending.slice(offset);
    return messages;
  }

  finish(): void {
    if (this.pending.byteLength !== 0) {
      throw new Error("MRS worker channel closed with a truncated frame");
    }
  }
}
