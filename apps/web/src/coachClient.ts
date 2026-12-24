import type { ClientMessage, ServerMessage } from "@unify/shared";

type Handler = (message: ServerMessage) => void;

let sessionToken = "";

export function setCoachSessionToken(token: string) {
  sessionToken = token;
}

export function getCoachSessionToken() {
  return sessionToken;
}

function coachHeaders(): HeadersInit {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (sessionToken) headers["X-Unify-Session"] = sessionToken;
  return headers;
}

function wsUrl() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}/ws`;
}

export class CoachClient {
  private socket: WebSocket | null = null;
  private sessionId: string | null = null;
  private cursor = 0;
  private pollTimer: number | null = null;
  private mode: "ws" | "http" | null = null;
  private handler: Handler;

  constructor(handler: Handler) {
    this.handler = handler;
  }

  async connect(): Promise<void> {
    if (this.mode) return;
    try {
      await this.openSocket();
      this.mode = "ws";
    } catch {
      this.mode = "http";
    }
  }

  async send(message: ClientMessage): Promise<void> {
    await this.connect();
    if (this.mode === "ws" && this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message));
      return;
    }
    this.mode = "http";
    if (message.type === "session.start") {
      const response = await fetch("/api/coach/start", {
        method: "POST",
        credentials: "include",
        headers: coachHeaders(),
        body: JSON.stringify(message),
      });
      if (!response.ok) throw new Error("Could not start call coaching.");
      const data = (await response.json()) as { sessionId: string; events: ServerMessage[] };
      this.sessionId = data.sessionId;
      this.cursor = 0;
      for (const event of data.events) this.handler(event);
      this.cursor = data.events.length;
      this.startPolling();
      return;
    }
    const sessionId = "sessionId" in message ? message.sessionId : this.sessionId;
    if (!sessionId) throw new Error("No coaching session is active.");
    const response = await fetch(`/api/coach/${sessionId}/message`, {
      method: "POST",
      credentials: "include",
      headers: coachHeaders(),
      body: JSON.stringify({ ...message, sessionId }),
    });
    if (!response.ok) throw new Error("The coaching server did not accept that action.");
    await this.pull(sessionId);
  }

  close() {
    this.socket?.close();
    this.socket = null;
    this.mode = null;
    if (this.pollTimer) window.clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  private openSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(wsUrl());
      const timer = window.setTimeout(() => {
        socket.close();
        reject(new Error("WebSocket timed out"));
      }, 2500);
      socket.onopen = () => {
        window.clearTimeout(timer);
        this.socket = socket;
        socket.send(JSON.stringify({ type: "hello", clientType: "web-dashboard" }));
        resolve();
      };
      socket.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error("WebSocket failed"));
      };
      socket.onmessage = (event) => {
        this.handler(JSON.parse(event.data) as ServerMessage);
      };
      socket.onclose = () => {
        if (this.mode === "ws") this.mode = null;
      };
    });
  }

  private startPolling() {
    if (this.pollTimer) window.clearInterval(this.pollTimer);
    this.pollTimer = window.setInterval(() => {
      if (this.sessionId) void this.pull(this.sessionId);
    }, 400);
  }

  private async pull(sessionId: string) {
    const response = await fetch(`/api/coach/${sessionId}/events?after=${this.cursor}`, {
      credentials: "include",
      headers: sessionToken ? { "X-Unify-Session": sessionToken } : undefined,
    });
    if (!response.ok) return;
    const data = (await response.json()) as { events: ServerMessage[] };
    for (const event of data.events) this.handler(event);
    this.cursor += data.events.length;
  }
}
