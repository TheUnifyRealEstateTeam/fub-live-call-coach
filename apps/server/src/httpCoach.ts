import type { Response } from "express";
import type { ClientMessage, ServerMessage } from "@unify/shared";
import type { SessionHub } from "./sessionHub.js";

interface Channel {
  sessionId?: string;
  events: ServerMessage[];
  listeners: Set<(message: ServerMessage) => void>;
  createdAt: number;
}

const MAX_SESSIONS = 200;
const MAX_EVENTS = 200;
const SESSION_TTL_MS = 30 * 60 * 1000;

export class HttpCoach {
  private channels = new Map<string, Channel>();

  constructor(private readonly hub: SessionHub) {}

  start(message: ClientMessage): { sessionId: string; events: ServerMessage[] } {
    this.sweep();
    if (this.channels.size >= MAX_SESSIONS) {
      throw new Error("Too many coaching sessions");
    }
    const channel: Channel = { events: [], listeners: new Set(), createdAt: Date.now() };
    const send = (payload: ServerMessage) => {
      if (channel.events.length >= MAX_EVENTS) return;
      channel.events.push(payload);
      for (const listener of channel.listeners) listener(payload);
    };
    const sessionId = this.hub.handle(message, send);
    if (!sessionId) {
      throw new Error("Session did not start");
    }
    channel.sessionId = sessionId;
    this.channels.set(sessionId, channel);
    return { sessionId, events: channel.events };
  }

  dispatch(sessionId: string, message: ClientMessage): ServerMessage[] {
    const channel = this.channels.get(sessionId);
    if (!channel) {
      throw new Error("Unknown coaching session");
    }
    const before = channel.events.length;
    this.hub.handle(message, (payload) => {
      if (channel.events.length >= MAX_EVENTS) return;
      channel.events.push(payload);
      for (const listener of channel.listeners) listener(payload);
    }, sessionId);
    return channel.events.slice(before);
  }

  eventsSince(sessionId: string, after: number): ServerMessage[] {
    const channel = this.channels.get(sessionId);
    if (!channel) return [];
    return channel.events.slice(Math.max(0, after));
  }

  private sweep(): void {
    const cutoff = Date.now() - SESSION_TTL_MS;
    for (const [id, channel] of this.channels) {
      if (channel.createdAt < cutoff) this.channels.delete(id);
    }
  }

  attach(sessionId: string, res: Response): void {
    const channel = this.channels.get(sessionId);
    if (!channel) {
      res.status(404).json({ error: "Unknown coaching session" });
      return;
    }
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    const write = (message: ServerMessage) => {
      res.write(`data: ${JSON.stringify(message)}\n\n`);
    };
    for (const event of channel.events) write(event);
    channel.listeners.add(write);
    res.on("close", () => {
      channel.listeners.delete(write);
    });
  }
}
