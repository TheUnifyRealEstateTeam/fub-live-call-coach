import type { Response } from "express";
import type { ClientMessage, ServerMessage } from "@unify/shared";
import type { HandleOptions, SessionHub } from "./sessionHub.js";

const MAX_EVENTS = 200;

export class HttpCoach {
  constructor(private readonly hub: SessionHub) {}

  async start(message: ClientMessage, options: HandleOptions = {}): Promise<{ sessionId: string; events: ServerMessage[] }> {
    const events: ServerMessage[] = [];
    const sessionId = await this.hub.handle(message, (payload) => {
      if (events.length < MAX_EVENTS) events.push(payload);
    }, undefined, options);
    if (!sessionId) {
      throw new Error("Session did not start");
    }
    return { sessionId, events };
  }

  async dispatch(sessionId: string, message: ClientMessage, options: HandleOptions = {}): Promise<ServerMessage[]> {
    const existing = await this.hub.eventsFor(sessionId);
    if (!existing) {
      throw new Error("Unknown coaching session");
    }
    const events: ServerMessage[] = [];
    await this.hub.handle(message, (payload) => {
      if (events.length < MAX_EVENTS) events.push(payload);
    }, sessionId, options);
    return events;
  }

  async eventsSince(sessionId: string, after: number, options: HandleOptions = {}): Promise<ServerMessage[]> {
    const before = await this.hub.eventsFor(sessionId);
    if (!before) return [];
    await this.hub.tickDemo(sessionId, () => undefined, options);
    const events = (await this.hub.eventsFor(sessionId)) ?? [];
    return events.slice(Math.max(0, after));
  }

  async attach(sessionId: string, res: Response, options: HandleOptions = {}): Promise<void> {
    const events = await this.hub.eventsFor(sessionId);
    if (!events) {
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
    for (const event of events) write(event);
    const timer = setInterval(() => {
      void this.eventsSince(sessionId, 0, options).then((next) => {
        for (const event of next.slice(events.length)) {
          events.push(event);
          write(event);
        }
      });
    }, 400);
    res.on("close", () => clearInterval(timer));
  }
}
