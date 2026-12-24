import { randomUUID } from "node:crypto";
import type {
  ClientMessage,
  ClientType,
  DemoScenario,
  PostCallChecklist,
  ServerMessage,
  SessionMode,
  TranscriptLine,
  UsState,
} from "@unify/shared";
import { isClientType } from "@unify/shared";
import { evaluateUtterance } from "./coaching.js";
import { getConsentStatus, requiresConsentAcknowledgement } from "./consent.js";
import { getDemoScenario } from "./demoScripts.js";
import type { PlaybookStore } from "./playbookStore.js";
import { withLivePrompt } from "./livePrompt.js";
import { clipText } from "./validate.js";

type Send = (message: ServerMessage) => void;

interface LiveSession {
  id: string;
  clientType: ClientType;
  mode: SessionMode;
  state: UsState;
  contactName?: string;
  demo?: DemoScenario;
  demoIndex: number;
  demoStatus: "idle" | "playing" | "paused" | "stopped" | "completed";
  consentAcknowledged: boolean;
  paused: boolean;
  muted: boolean;
  noCount: number;
  timer?: NodeJS.Timeout;
  send: Send;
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

  handle(raw: unknown, send: Send, currentSessionId?: string): string | undefined {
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
        const session = this.startSession(message, send);
        return session.id;
      }
      case "consent.acknowledge": {
        const session = this.sessions.get(message.sessionId);
        if (!session) {
          send({ type: "error", message: "Unknown session" });
          return currentSessionId;
        }
        session.consentAcknowledged = true;
        session.send({
          type: "consent.status",
          sessionId: session.id,
          consent: getConsentStatus(session.state),
          acknowledged: true,
        });
        return session.id;
      }
      case "transcript.utterance": {
        const text = clipText(message.text, 2000);
        if (!text || typeof message.sessionId !== "string") {
          send({ type: "error", message: "Invalid transcript line" });
          return currentSessionId;
        }
        void this.ingest(message.sessionId, text, message.speaker ?? "unknown", message.isFinal !== false).catch(() => {
          send({ type: "error", message: "Could not coach that line" });
        });
        return message.sessionId;
      }
      case "demo.control": {
        this.controlDemo(message.sessionId, message.action);
        return message.sessionId;
      }
      case "session.control": {
        this.controlSession(message.sessionId, message.action);
        return message.sessionId;
      }
      case "session.stop": {
        this.stopSession(message.sessionId);
        return undefined;
      }
      default:
        send({ type: "error", message: "Unknown message type" });
        return currentSessionId;
    }
  }

  disconnect(sessionId?: string): void {
    if (sessionId) this.stopSession(sessionId, false);
  }

  private startSession(
    message: Extract<ClientMessage, { type: "session.start" }>,
    send: Send,
  ): LiveSession {
    if (this.sessions.size >= 200) {
      send({ type: "error", message: "Too many coaching sessions", code: "session_limit" });
      return {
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
        send,
      };
    }
    const demo = message.demoId ? getDemoScenario(message.demoId) : undefined;
    const state = demo?.state ?? message.state;
    const session: LiveSession = {
      id: randomUUID(),
      clientType: message.clientType,
      mode: message.mode,
      state,
      contactName: message.contactName ?? demo?.contactName,
      demo,
      demoIndex: 0,
      demoStatus: "idle",
      consentAcknowledged: !requiresConsentAcknowledgement(state),
      paused: false,
      muted: false,
      noCount: 0,
      send,
    };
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
  ): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    if (session.paused) return;
    if (!this.canCapture(session)) return;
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

    if (!isFinal || session.muted || session.paused) return;
    if (speaker === "isa") return;

    const result = evaluateUtterance(trimmed, this.store.list(), {
      sessionId,
      noCount: session.noCount,
    });
    session.noCount = result.noCount;
    session.send({ type: "coaching.card", card: withLivePrompt(result.card) });
  }

  private controlDemo(sessionId: string, action: "play" | "pause" | "resume" | "stop" | "restart"): void {
    const session = this.sessions.get(sessionId);
    if (!session?.demo) {
      session?.send({ type: "error", message: "No demo scenario on this session" });
      return;
    }
    if (action === "play" || action === "resume") {
      if (!this.canCapture(session)) return;
      session.paused = false;
      session.demoStatus = "playing";
      this.emitDemo(session);
      this.scheduleDemo(session);
      return;
    }
    if (action === "pause") {
      session.paused = true;
      session.demoStatus = "paused";
      this.clearTimer(session);
      this.emitDemo(session);
      return;
    }
    if (action === "restart") {
      this.clearTimer(session);
      session.demoIndex = 0;
      session.noCount = 0;
      session.paused = false;
      session.demoStatus = "playing";
      if (!this.canCapture(session)) return;
      this.emitDemo(session);
      this.scheduleDemo(session);
      return;
    }
    session.demoStatus = "stopped";
    this.clearTimer(session);
    this.emitDemo(session);
  }

  private scheduleDemo(session: LiveSession): void {
    this.clearTimer(session);
    if (!session.demo || session.demoStatus !== "playing") return;
    if (session.demoIndex >= session.demo.utterances.length) {
      session.demoStatus = "completed";
      this.emitDemo(session);
      return;
    }
    const tick = Number(process.env.DEMO_TICK_MS || 2200);
    session.timer = setTimeout(() => {
      void this.playNext(session);
    }, tick);
  }

  private async playNext(session: LiveSession): Promise<void> {
    if (!session.demo || session.demoStatus !== "playing" || session.paused) return;
    const utterance = session.demo.utterances[session.demoIndex];
    session.demoIndex += 1;
    await this.ingest(session.id, utterance.text, utterance.speaker, true);
    this.emitDemo(session);
    this.scheduleDemo(session);
  }

  private emitDemo(session: LiveSession): void {
    if (!session.demo) return;
    session.send({
      type: "demo.status",
      sessionId: session.id,
      demoId: session.demo.id,
      status: session.demoStatus,
      index: session.demoIndex,
      total: session.demo.utterances.length,
    });
  }

  private controlSession(sessionId: string, action: "pause" | "resume" | "mute" | "unmute" | "stop"): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    if (action === "pause") session.paused = true;
    if (action === "resume") session.paused = false;
    if (action === "mute") session.muted = true;
    if (action === "unmute") session.muted = false;
    if (action === "stop") this.stopSession(sessionId);
  }

  private stopSession(sessionId: string, notify = true): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.clearTimer(session);
    if (notify) {
      session.send({ type: "session.ended", sessionId, checklist: checklist() });
    }
    this.sessions.delete(sessionId);
  }

  private clearTimer(session: LiveSession): void {
    if (session.timer) {
      clearTimeout(session.timer);
      session.timer = undefined;
    }
  }
}
