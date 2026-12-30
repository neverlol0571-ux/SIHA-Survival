export const PROTOCOL_VERSION = 1 as const;

export type MessageKind =
  | "auth.authenticate"
  | "auth.accepted"
  | "auth.rejected"
  | "world.event"
  | "session.join"
  | "session.leave"
  | "session.snapshot.request"
  | "session.snapshot"
  | "player.input"
  | "player.state"
  | "player.presence"
  | "profile.sync"
  | "server.ack"
  | "server.error"
  | "heartbeat";

export interface ProtocolEnvelope<TPayload extends Record<string, unknown> = Record<string, unknown>> {
  protocol: typeof PROTOCOL_VERSION;
  message_id: string;
  kind: MessageKind;
  sent_at: string;
  session_id: string | null;
  sequence: number;
  payload: TPayload;
}

export interface ServerErrorPayload {
  code: string;
  message: string;
  retryable: boolean;
}

export function createEnvelope<T extends Record<string, unknown>>(
  kind: MessageKind,
  payload: T,
  options: { sessionId?: string | null; sequence?: number } = {},
): ProtocolEnvelope<T> {
  return {
    protocol: PROTOCOL_VERSION,
    message_id: crypto.randomUUID(),
    kind,
    sent_at: new Date().toISOString(),
    session_id: options.sessionId ?? null,
    sequence: options.sequence ?? 0,
    payload,
  };
}

const MESSAGE_KINDS = new Set<MessageKind>(["auth.authenticate", "auth.accepted", "auth.rejected", "world.event", "session.join", "session.leave", "session.snapshot.request", "session.snapshot", "player.input", "player.state", "player.presence", "profile.sync", "server.ack", "server.error", "heartbeat"]);

export function isProtocolEnvelope(value: unknown): value is ProtocolEnvelope {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return item.protocol === PROTOCOL_VERSION
    && typeof item.message_id === "string"
    && typeof item.kind === "string"
    && MESSAGE_KINDS.has(item.kind as MessageKind)
    && typeof item.sent_at === "string"
    && (typeof item.session_id === "string" || item.session_id === null)
    && Number.isInteger(item.sequence)
    && typeof item.payload === "object"
    && item.payload !== null
    && !Array.isArray(item.payload);
}
