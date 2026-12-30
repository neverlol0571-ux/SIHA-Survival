import { createEnvelope, isProtocolEnvelope, type MessageKind, type ProtocolEnvelope } from "../shared/protocol";

export type ConnectionState = "idle" | "connecting" | "authenticating" | "connected" | "reconnecting" | "closed" | "disconnected" | "error";
export type TokenProvider = () => Promise<string | null>;
export type ConnectionOptions = {
  onState?: (state: ConnectionState, detail?: string) => void;
  onMessage?: (message: ProtocolEnvelope) => void;
  onError?: (error: Error) => void;
  heartbeatMs?: number;
  maxReconnectDelayMs?: number;
};

const CLIENT_ONLY_KINDS: MessageKind[] = [
  "session.join", "session.leave", "session.snapshot.request", "player.input", "profile.sync", "heartbeat"
];

export class GameConnection {
  private socket: WebSocket | null = null;
  private state: ConnectionState = "idle";
  private sequence = 0;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lastHeartbeatAt = 0;
  private manuallyClosed = false;
  private tokenProvider: TokenProvider | null = null;

  constructor(private readonly url: string, private readonly options: ConnectionOptions = {}) {}
  get connectionState(): ConnectionState { return this.state; }

  async connect(tokenProvider: TokenProvider): Promise<void> {
    if (!this.url) throw new Error("VITE_GAME_SERVER_URL is not configured.");
    if (!/^wss:\/\//i.test(this.url) && !/^ws:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(this.url)) {
      throw new Error("Game server must use secure WSS (WS is allowed only for localhost).");
    }
    this.manuallyClosed = false;
    this.tokenProvider = tokenProvider;
    this.reconnectAttempt = 0;
    await this.open(false);
  }

  private setState(state: ConnectionState, detail?: string): void {
    this.state = state;
    this.options.onState?.(state, detail);
  }

  private async open(isReconnect: boolean): Promise<void> {
    if (this.manuallyClosed || !this.tokenProvider) return;
    this.setState(isReconnect ? "reconnecting" : "connecting");
    let token: string | null;
    try { token = await this.tokenProvider(); }
    catch (error) { this.fail(error); return; }
    if (!token) { this.fail(new Error("Sign in before connecting to the game server.")); return; }

    const socket = new WebSocket(this.url, "siha.v1");
    this.socket = socket;
    socket.onopen = () => {
      if (socket !== this.socket) return;
      this.setState("authenticating");
      this.sendRaw(createEnvelope("auth.authenticate", { access_token: token }, { sequence: ++this.sequence }));
    };
    socket.onmessage = event => {
      if (socket !== this.socket) return;
      if (typeof event.data !== "string" || event.data.length > 256_000) {
        this.fail(new Error("Invalid or oversized server message."));
        socket.close(1009, "Invalid message");
        return;
      }
      let parsed: unknown;
      try { parsed = JSON.parse(event.data); } catch {
        this.fail(new Error("Server sent invalid JSON."));
        socket.close(1003, "Invalid JSON");
        return;
      }
      if (!isProtocolEnvelope(parsed)) {
        this.fail(new Error("Server message does not match SIHA protocol v1."));
        socket.close(1002, "Protocol mismatch");
        return;
      }
      if (parsed.kind === "auth.accepted") {
        this.lastHeartbeatAt = Date.now();
        this.reconnectAttempt = 0;
        this.setState("connected");
        this.startHeartbeat();
      } else if (parsed.kind === "heartbeat") {
        this.lastHeartbeatAt = Date.now();
        this.options.onMessage?.(parsed);
      } else if (parsed.kind === "auth.rejected") {
        const message = typeof parsed.payload.message === "string" ? parsed.payload.message : "Server rejected authentication.";
        this.fail(new Error(message));
        this.manuallyClosed = true;
        socket.close(1008, "Authentication rejected");
      } else {
        this.options.onMessage?.(parsed);
      }
    };
    socket.onerror = () => this.options.onError?.(new Error("WebSocket transport error."));
    socket.onclose = event => {
      if (socket !== this.socket) return;
      this.stopHeartbeat();
      this.socket = null;
      if (this.manuallyClosed) { this.setState("closed"); return; }
      if (event.code === 1012 || event.reason === "UPSTREAM_UNAVAILABLE") {
        this.setState("error", "Сервер отключил игровые сессии: недоступно облачное хранилище или серверный компонент.");
        this.options.onError?.(new Error("Проблема на стороне игрового сервера. Попробуйте позже."));
        return;
      }
      this.setState("disconnected", "Соединение с игровым сервером потеряно (" + event.code + ").");
    };
  }

  private sendRaw(message: ProtocolEnvelope): void {
    if (this.socket?.readyState !== WebSocket.OPEN) throw new Error("Game server connection is not open.");
    this.socket.send(JSON.stringify(message));
  }

  send(kind: Extract<MessageKind, "session.join" | "session.leave" | "session.snapshot.request" | "player.input" | "profile.sync">, payload: Record<string, unknown>, sessionId: string | null = null): void {
    if (this.state !== "connected") throw new Error("Not authenticated with the game server.");
    if (!CLIENT_ONLY_KINDS.includes(kind)) throw new Error("Unsupported client message.");
    this.sendRaw(createEnvelope(kind, payload, { sessionId, sequence: ++this.sequence }));
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    const interval = this.options.heartbeatMs ?? 15_000;
    this.lastHeartbeatAt = Date.now();
    this.heartbeatTimer = setInterval(() => {
      if (this.state !== "connected") return;
      if (Date.now() - this.lastHeartbeatAt > interval * 2.5) {
        this.setState("disconnected", "Игровой сервер перестал отвечать. Соединение закрыто; можно запросить переподключение.");
        this.socket?.close(4000, "Heartbeat timeout");
        return;
      }
      try { this.sendRaw(createEnvelope("heartbeat", { client_time: new Date().toISOString() }, { sequence: ++this.sequence })); }
      catch (error) { this.fail(error); this.socket?.close(4000, "Heartbeat send failed"); }
    }, interval);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  async reconnect(): Promise<void> {
    if (!this.tokenProvider) throw new Error("Сначала выполните подключение к игровому серверу.");
    this.manuallyClosed = false;
    this.reconnectAttempt = 0;
    await this.open(false);
  }

  private scheduleReconnect(): void {
    if (this.manuallyClosed || this.reconnectTimer) return;
    const delay = Math.min(30_000, 750 * 2 ** Math.min(this.reconnectAttempt++, 5), this.options.maxReconnectDelayMs ?? 30_000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.open(true);
    }, delay);
  }

  private fail(error: unknown): void {
    const normalized = error instanceof Error ? error : new Error(String(error));
    this.setState("error", normalized.message);
    this.options.onError?.(normalized);
  }

  close(): void {
    this.manuallyClosed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.stopHeartbeat();
    this.socket?.close(1000, "Client closed");
    this.socket = null;
    this.setState("closed");
  }
}
