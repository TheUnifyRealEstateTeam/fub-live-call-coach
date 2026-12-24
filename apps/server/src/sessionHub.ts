import { randomUUID } from "node:crypto";
import type {
  ClientMessage,
  ClientType,
  CoachInputSource,
  PostCallChecklist,
  ServerMessage,
  SessionMode,
  TranscriptLine,
  UsState,
} from "@unify/shared";
import { isClientType, latestCoachingCardFromEvents, shouldReplaceCoachingCard } from "@unify/shared";
import { evaluateUtterance } from "./coaching.js";
import { getConsentStatus, requiresConsentAcknowledgement } from "./consent.js";
import { getDemoScenario } from "./demoScripts.js";
import { refineCoachingCard } from "./optionalAi.js";
import type { PlaybookStore } from "./playbookStore.js";
import {
  countSessions,
  deleteSession,
  demoFor,
  loadSession,
  saveSession,
  sweepSessions,
  type StoredSession,
} from "./sessionStore.js";
import { clipText } from "./validate.js";

type Send = (message: ServerMessage) => void;

export interface HandleOptions {
  demoTimers?: boolean;
  allowPaidAi?: boolean;
}

interface LiveSession extends StoredSession {
  send: Send;
  timer?: NodeJS.Timeout;
  demoTimers: boolean;
  allowPaidAi: boolean;
}

type SessionStart = Extract<ClientMessage, { type: "session.start" }>;

function recentTranscriptLines(events: ServerMessage[]): string[] {
  const lines: string[] = [];
  for (const event of events) {
    if (event.type === "transcript.line") lines.push(event.line.text);
  }
  return lines.slice(-6);
}

function checklist(): PostCallChecklist {
  return {
    disposition: "Set the Follow Up Boss disposition before the next dial.",
    notes: {
      motivation: "",
      timeline: "",
      destination: "",
      representationStatus: "",
    },
    nextAction: "",
    nextActionDate: "",
    fubReminder:
      "Log disposition, notes (motivation, timeline, destination, representation), and next action/date in Follow Up Boss.",
  };
}

export class SessionHub {
  private sessions = new Map<string, LiveSession>();

  constructor(private readonly store: PlaybookStore) {}

  async handle(
    raw: unknown,
    send: Send,
    currentSessionId?: string,
    options: HandleOptions = {},
  ): Promise<string | undefined> {
    const message = raw as ClientMessage;
    if (!message || typeof message !== "object" || !("type" in message)) {
      send({ type: "error", message: "Invalid message" });
      return currentSessionId;
    }

    switch (message.type) {
      case "hello": {
        if (!isClientType(message.clientType)) {
          send({ type: "error", message: "Unsupported clientType", code: "bad_client" });
          return currentSessionId;
        }
        send({ type: "hello.ok", clientType: message.clientType, protocolVersion: 1 });
        return currentSessionId;
      }
      case "session.start": {
        if (!isClientType(message.clientType)) {
          send({ type: "error", message: "Unsupported clientType", code: "bad_client" });
          return currentSessionId;
        }
        if (message.state !== "NJ" && message.state !== "PA") {
          send({ type: "error", message: "state must be NJ or PA" });
          return currentSessionId;
        }
        const session = await this.startSession(message as SessionStart, send, options);
        return session.id || currentSessionId;
      }
      case "consent.acknowledge": {
        const session = await this.requireSession(message.sessionId, send, options);
        if (!session) return currentSessionId;
        session.consentAcknowledged = true;
        session.send({
          type: "consent.status",
          sessionId: session.id,
          consent: getConsentStatus(session.state),
          acknowledged: true,
        });
        await this.persist(session);
        return session.id;
      }
      case "transcript.utterance": {
        const text = clipText(message.text, 2000);
        if (!text || typeof message.sessionId !== "string") {
          send({ type: "error", message: "Invalid transcript line" });
          return currentSessionId;
        }
        try {
          await this.ingest(
            message.sessionId,
            text,
            message.speaker ?? "unknown",
            message.isFinal !== false,
            send,
            options,
            message.source === "live-audio" ? "live-audio" : "manual",
          );
        } catch {
          send({ type: "error", message: "Could not coach that line" });
        }
        return message.sessionId;
      }
      case "demo.control": {
        await this.controlDemo(message.sessionId, message.action, send, options);
        return message.sessionId;
      }
      case "session.control": {
        await this.controlSession(message.sessionId, message.action, send, options);
        return message.sessionId;
      }
      case "session.stop": {
        await this.stopSession(message.sessionId, send, true);
        return undefined;
      }
      default:
        send({ type: "error", message: "Unknown message type" });
        return currentSessionId;
    }
  }

  async tickDemo(sessionId: string, send: Send, options: HandleOptions = {}): Promise<void> {
    const session = await this.requireSession(sessionId, send, { ...options, demoTimers: false });
    if (!session?.demoId || session.demoStatus !== "playing" || session.paused) return;
    const demo = demoFor(session);
    if (!demo) return;
    const tick = Number(process.env.DEMO_TICK_MS || 2200);
    while (session.demoStatus === "playing" && session.demoIndex < demo.utterances.length) {
      if (Date.now() - session.lastDemoAt < tick) break;
      await this.playNext(session);
    }
    if (session.demoIndex >= demo.utterances.length && session.demoStatus === "playing") {
      session.demoStatus = "completed";
      this.emitDemo(session);
      await this.persist(session);
    }
  }

  async eventsFor(sessionId: string): Promise<ServerMessage[] | null> {
    const stored = await loadSession(sessionId);
    if (stored) {
      this.cacheStored(stored);
      return stored.events ?? [];
    }
    const cached = this.sessions.get(sessionId);
    return cached ? cached.events : null;
  }

  disconnect(sessionId?: string): void {
    if (!sessionId) return;
    const session = this.sessions.get(sessionId);
    if (session) this.clearTimer(session);
    this.sessions.delete(sessionId);
  }

  private async startSession(
    message: SessionStart,
    send: Send,
    options: HandleOptions,
  ): Promise<LiveSession> {
    await sweepSessions();
    if ((await countSessions()) >= 200) {
      send({ type: "error", message: "Too many coaching sessions", code: "session_limit" });
      return this.wrap(
        {
          id: "",
          clientType: message.clientType,
          mode: message.mode,
          state: message.state,
          demoIndex: 0,
          demoStatus: "idle",
          consentAcknowledged: false,
          paused: false,
          muted: false,
          noCount: 0,
          lastDemoAt: 0,
          createdAt: Date.now(),
          events: [],
        },
        send,
        options,
      );
    }
    const demo = message.demoId ? getDemoScenario(message.demoId) : undefined;
    const state = demo?.state ?? message.state;
    const session = this.wrap(
      {
        id: randomUUID(),
        clientType: message.clientType,
        mode: message.mode,
        state,
        contactName: message.contactName ?? demo?.contactName,
        demoId: demo?.id,
        demoIndex: 0,
        demoStatus: "idle",
        consentAcknowledged: !requiresConsentAcknowledgement(state),
        paused: false,
        muted: false,
        noCount: 0,
        lastDemoAt: 0,
        createdAt: Date.now(),
        events: [],
      },
      send,
      options,
    );
    this.sessions.set(session.id, session);
    send({
      type: "session.started",
      sessionId: session.id,
      mode: session.mode,
      state: session.state,
      consent: getConsentStatus(session.state),
    });
    send({
      type: "consent.status",
      sessionId: session.id,
      consent: getConsentStatus(session.state),
      acknowledged: session.consentAcknowledged,
    });
    await this.persist(session);
    return session;
  }

  private canCapture(session: LiveSession): boolean {
    if (requiresConsentAcknowledgement(session.state) && !session.consentAcknowledged) {
      session.send({
        type: "error",
        message: "Pennsylvania consent is required before recording or transcription.",
        code: "pa_consent_required",
      });
      return false;
    }
    return true;
  }

  private async ingest(
    sessionId: string,
    text: string,
    speaker: TranscriptLine["speaker"],
    isFinal: boolean,
    send: Send,
    options: HandleOptions,
    source: CoachInputSource = "manual",
  ): Promise<void> {
    const session = await this.requireSession(sessionId, send, options);
    if (!session) return;
    if (session.paused) return;
    if (!this.canCapture(session)) {
      await this.persist(session);
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;

    const line: TranscriptLine = {
      id: randomUUID(),
      sessionId,
      speaker,
      text: trimmed,
      isFinal,
      at: new Date().toISOString(),
    };
    session.send({ type: "transcript.line", line });

    if (!isFinal || session.muted || session.paused) {
      await this.persist(session);
      return;
    }
    if (speaker === "isa") {
      await this.persist(session);
      return;
    }

    const result = evaluateUtterance(trimmed, this.store.list(), {
      sessionId,
      noCount: session.noCount,
    });
    session.noCount = result.noCount;
    const card = await refineCoachingCard(
      result.card,
      trimmed,
      Boolean(options.allowPaidAi),
      recentTranscriptLines(session.events),
    );
    const current = session.latestCard ?? latestCoachingCardFromEvents(session.events);
    if (
      source === "live-audio" &&
      !shouldReplaceCoachingCard(current, card, { source, now: Date.now() })
    ) {
      await this.persist(session);
      return;
    }
    session.latestCard = card;
    session.send({ type: "coaching.card", card, source });
    await this.persist(session);
  }

  private async controlDemo(
    sessionId: string,
    action: "play" | "pause" | "resume" | "stop" | "restart",
    send: Send,
    options: HandleOptions,
  ): Promise<void> {
    const session = await this.requireSession(sessionId, send, options);
    if (!session?.demoId) {
      session?.send({ type: "error", message: "No demo scenario on this session" });
      if (session) await this.persist(session);
      return;
    }
    if (action === "play" || action === "resume") {
      if (!this.canCapture(session)) {
        await this.persist(session);
        return;
      }
      session.paused = false;
      session.demoStatus = "playing";
      await this.playNext(session);
      this.scheduleDemo(session);
      return;
    }
    if (action === "pause") {
      session.paused = true;
      session.demoStatus = "paused";
      this.clearTimer(session);
      this.emitDemo(session);
      await this.persist(session);
      return;
    }
    if (action === "restart") {
      this.clearTimer(session);
      session.demoIndex = 0;
      session.noCount = 0;
      session.paused = false;
      session.demoStatus = "playing";
      if (!this.canCapture(session)) {
        await this.persist(session);
        return;
      }
      await this.playNext(session);
      this.scheduleDemo(session);
      return;
    }
    session.demoStatus = "stopped";
    this.clearTimer(session);
    this.emitDemo(session);
    await this.persist(session);
  }

  private scheduleDemo(session: LiveSession): void {
    this.clearTimer(session);
    if (!session.demoTimers || !session.demoId || session.demoStatus !== "playing") return;
    const demo = demoFor(session);
    if (!demo) return;
    if (session.demoIndex >= demo.utterances.length) {
      session.demoStatus = "completed";
      this.emitDemo(session);
      void this.persist(session);
      return;
    }
    const tick = Number(process.env.DEMO_TICK_MS || 2200);
    session.timer = setTimeout(() => {
      void this.playNext(session).then(() => this.scheduleDemo(session));
    }, tick);
  }

  private async playNext(session: LiveSession): Promise<void> {
    const demo = demoFor(session);
    if (!demo || session.demoStatus !== "playing" || session.paused) return;
    if (session.demoIndex >= demo.utterances.length) {
      session.demoStatus = "completed";
      this.emitDemo(session);
      await this.persist(session);
      return;
    }
    const utterance = demo.utterances[session.demoIndex];
    session.demoIndex += 1;
    session.lastDemoAt = Date.now();
    await this.persist(session);
    await this.ingest(session.id, utterance.text, utterance.speaker, true, session.send, {
      demoTimers: session.demoTimers,
      allowPaidAi: session.allowPaidAi,
    });
    this.emitDemo(session);
    await this.persist(session);
  }

  private emitDemo(session: LiveSession): void {
    if (!session.demoId) return;
    const demo = demoFor(session);
    session.send({
      type: "demo.status",
      sessionId: session.id,
      demoId: session.demoId,
      status: session.demoStatus,
      index: session.demoIndex,
      total: demo?.utterances.length ?? 0,
    });
  }

  private async controlSession(
    sessionId: string,
    action: "pause" | "resume" | "mute" | "unmute" | "stop",
    send: Send,
    options: HandleOptions,
  ): Promise<void> {
    const session = await this.requireSession(sessionId, send, options);
    if (!session) return;
    if (action === "pause") session.paused = true;
    if (action === "resume") session.paused = false;
    if (action === "mute") session.muted = true;
    if (action === "unmute") session.muted = false;
    if (action === "stop") {
      await this.stopSession(sessionId, send, true);
      return;
    }
    await this.persist(session);
  }

  private async stopSession(sessionId: string, send: Send, notify: boolean): Promise<void> {
    const session = await this.resolveSession(sessionId, send, {});
    if (!session) return;
    this.clearTimer(session);
    if (notify) {
      session.send({ type: "session.ended", sessionId, checklist: checklist() });
    }
    this.sessions.delete(sessionId);
    await deleteSession(sessionId);
  }

  private async requireSession(sessionId: string, send: Send, options: HandleOptions): Promise<LiveSession | null> {
    const session = await this.resolveSession(sessionId, send, options);
    if (!session) {
      send({ type: "error", message: "Unknown session" });
      return null;
    }
    session.send = (message) => {
      if (session.events.length < 200) session.events.push(message);
      send(message);
    };
    session.demoTimers = Boolean(options.demoTimers);
    session.allowPaidAi = Boolean(options.allowPaidAi);
    return session;
  }

  private async resolveSession(sessionId: string, send: Send, options: HandleOptions): Promise<LiveSession | null> {
    const stored = await loadSession(sessionId);
    if (stored) return this.applyStored(stored, send, options);
    return this.sessions.get(sessionId) ?? null;
  }

  private applyStored(stored: StoredSession, send: Send, options: HandleOptions): LiveSession {
    const existing = this.sessions.get(stored.id);
    if (existing) {
      this.copyStored(existing, stored);
      return existing;
    }
    const session = this.wrap(stored, send, options);
    this.sessions.set(session.id, session);
    return session;
  }

  private cacheStored(stored: StoredSession): void {
    const existing = this.sessions.get(stored.id);
    if (existing) this.copyStored(existing, stored);
  }

  private copyStored(session: LiveSession, stored: StoredSession): void {
    session.clientType = stored.clientType;
    session.mode = stored.mode;
    session.state = stored.state;
    session.contactName = stored.contactName;
    session.demoId = stored.demoId;
    session.demoIndex = stored.demoIndex;
    session.demoStatus = stored.demoStatus;
    session.consentAcknowledged = stored.consentAcknowledged;
    session.paused = stored.paused;
    session.muted = stored.muted;
    session.noCount = stored.noCount;
    session.lastDemoAt = stored.lastDemoAt;
    session.createdAt = stored.createdAt;
    session.events = stored.events ?? [];
    session.latestCard = stored.latestCard ?? latestCoachingCardFromEvents(session.events) ?? undefined;
  }

  private wrap(stored: StoredSession, send: Send, options: HandleOptions): LiveSession {
    const session = {
      ...stored,
      events: stored.events ?? [],
      demoTimers: Boolean(options.demoTimers),
      allowPaidAi: Boolean(options.allowPaidAi),
      send: (_message: ServerMessage) => undefined,
    } as LiveSession;
    session.send = (message) => {
      if (session.events.length < 200) session.events.push(message);
      send(message);
    };
    return session;
  }

  private async persist(session: LiveSession): Promise<void> {
    if (!session.id) return;
    const { send: _send, timer: _timer, demoTimers: _demoTimers, allowPaidAi: _allowPaidAi, ...stored } = session;
    await saveSession(stored);
  }

  private clearTimer(session: LiveSession): void {
    if (session.timer) {
      clearTimeout(session.timer);
      session.timer = undefined;
    }
  }
}
