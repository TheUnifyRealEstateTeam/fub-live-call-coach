import type { ClientMessage, ServerMessage } from "@unify/shared";

type Handler = (message: ServerMessage) => void;

const TOKEN_KEY = "unify-coach-session";

let sessionToken = "";

export function setCoachSessionToken(token: string) {
  sessionToken = token;
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Ignore storage failures in locked-down iframes.
  }
}

export function getCoachSessionToken() {
  if (sessionToken) return sessionToken;
  try {
    sessionToken = localStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    sessionToken = "";
  }
  return sessionToken;
}

export function restoreCoachSessionTokenFromHash() {
  const hash = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : window.location.hash;
  const params = new URLSearchParams(hash);
  const token = params.get("session") ?? "";
  if (token) setCoachSessionToken(token);
  return getCoachSessionToken();
}

function coachHeaders(): HeadersInit {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const token = getCoachSessionToken();
  if (token) headers["X-Unify-Session"] = token;
  return headers;
}

function wsUrl() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}/ws`;
}

/** Vercel and other HTTPS hosts do not expose `/ws`; skip the failed handshake. */
export function preferHttpCoach(): boolean {
  if (typeof location === "undefined") return true;
  if (location.protocol === "https:") return true;
  const host = location.hostname.toLowerCase();
  return host === "vercel.app" || host.endsWith(".vercel.app");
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
    if (preferHttpCoach()) {
      this.mode = "http";
      return;
    }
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
      if (message.mode === "demo") this.startPolling();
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
    const data = (await response.json()) as { events?: ServerMessage[] };
    const events = data.events ?? [];
    for (const event of events) this.handler(event);
    this.cursor += events.length;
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
    const token = getCoachSessionToken();
    const response = await fetch(`/api/coach/${sessionId}/events?after=${this.cursor}`, {
      credentials: "include",
      headers: token ? { "X-Unify-Session": token } : undefined,
    });
    if (!response.ok) return;
    const data = (await response.json()) as { events: ServerMessage[] };
    for (const event of data.events) this.handler(event);
    this.cursor += data.events.length;
  }
}
