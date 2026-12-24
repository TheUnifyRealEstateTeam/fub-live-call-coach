/** Clients that share the Unify Live Call Coach WebSocket protocol. */
export const CLIENT_TYPES = [
  "chrome-extension",
  "web-dashboard",
  "mobile-app",
  "twilio-stream",
] as const;

export type ClientType = (typeof CLIENT_TYPES)[number];

export function isClientType(value: unknown): value is ClientType {
  return typeof value === "string" && (CLIENT_TYPES as readonly string[]).includes(value);
}

export type UsState = "NJ" | "PA";

export type ConsentRegime = "one-party" | "all-party";

export interface ConsentStatus {
  state: UsState;
  regime: ConsentRegime;
  recordingAllowedWithoutExtraConsent: boolean;
  bannerRequired: boolean;
  bannerTone: "info" | "danger";
  title: string;
  message: string;
}

export type SessionMode = "demo" | "live-mic" | "tab-capture" | "twilio";

export type CallStage =
  | "open"
  | "permission"
  | "reason"
  | "discovery"
  | "representation"
  | "objection"
  | "transition"
  | "appointment"
  | "confirm"
  | "nurture"
  | "compliance";

export type PlaybookKind = "framework" | "objection" | "script" | "stage";

export interface PlaybookStep {
  name: string;
  guidance: string;
}

export interface Playbook {
  id: string;
  kind: PlaybookKind;
  name: string;
  category: string;
  frameworkName: string;
  frameworkStep: string;
  triggers: string[];
  responses: string[];
  followUpQuestion: string;
  tonalityCue: string;
  complianceNote?: string;
  steps?: PlaybookStep[];
  body?: string;
  priority: number;
  enabled: boolean;
  updatedAt: string;
}

export type ComplianceAction =
  | "log-dnc"
  | "respect-representation"
  | "refer-to-agent"
  | "end-call"
  | "none";

export interface CoachingCard {
  id: string;
  sessionId: string;
  utterance: string;
  detected: string;
  kind: "objection" | "stage" | "compliance";
  category: string;
  frameworkName: string;
  frameworkStep: string;
  responses: string[];
  followUpQuestion: string;
  tonalityCue: string;
  complianceNote?: string;
  complianceAction?: ComplianceAction;
  fubPrompt?: string;
  playbookId?: string;
  createdAt: string;
  sayLine?: string;
  shortLabel?: string;
  badge?: "red" | "amber" | "none";
}

export interface PostCallChecklist {
  disposition: string;
  notes: {
    motivation: string;
    timeline: string;
    destination: string;
    representationStatus: string;
  };
  nextAction: string;
  nextActionDate: string;
  fubReminder: string;
}

export interface TranscriptLine {
  id: string;
  sessionId: string;
  speaker: "isa" | "lead" | "unknown";
  text: string;
  isFinal: boolean;
  at: string;
}

export interface DemoUtterance {
  speaker: "isa" | "lead";
  text: string;
  pauseMs?: number;
}

export interface DemoScenario {
  id: string;
  title: string;
  state: UsState;
  contactName: string;
  town: string;
  phone: string;
  email: string;
  source: string;
  stage: string;
  tags: string[];
  summary: string;
  expectedCards: string[];
  utterances: DemoUtterance[];
}

export type SessionEventType =
  | "session.started"
  | "session.paused"
  | "session.resumed"
  | "session.stopped"
  | "transcript.line"
  | "coaching.card"
  | "consent.required"
  | "consent.acknowledged"
  | "demo.status"
  | "error";

export interface SessionEvent<T = unknown> {
  type: SessionEventType;
  sessionId: string;
  payload: T;
  at: string;
}

/** Client → server WebSocket messages. */
export type ClientMessage =
  | {
      type: "hello";
      clientType: ClientType;
      sessionId?: string;
    }
  | {
      type: "session.start";
      clientType: ClientType;
      mode: SessionMode;
      state: UsState;
      contactName?: string;
      contactId?: string;
      demoId?: string;
    }
  | {
      type: "consent.acknowledge";
      sessionId: string;
      state: UsState;
    }
  | {
      type: "transcript.utterance";
      sessionId: string;
      text: string;
      speaker?: "isa" | "lead" | "unknown";
      isFinal?: boolean;
      source?: "live-audio" | "manual";
    }
  | {
      type: "demo.control";
      sessionId: string;
      action: "play" | "pause" | "resume" | "stop" | "restart";
    }
  | {
      type: "session.control";
      sessionId: string;
      action: "pause" | "resume" | "mute" | "unmute" | "stop";
    }
  | {
      type: "session.stop";
      sessionId: string;
    };

/** Server → client WebSocket messages. */
export type ServerMessage =
  | {
      type: "hello.ok";
      clientType: ClientType;
      protocolVersion: 1;
    }
  | {
      type: "session.started";
      sessionId: string;
      mode: SessionMode;
      state: UsState;
      consent: ConsentStatus;
    }
  | {
      type: "consent.status";
      sessionId: string;
      consent: ConsentStatus;
      acknowledged: boolean;
    }
  | {
      type: "transcript.line";
      line: TranscriptLine;
    }
  | {
      type: "coaching.card";
      card: CoachingCard;
      source?: "live-audio" | "manual";
    }
  | {
      type: "demo.status";
      sessionId: string;
      demoId: string;
      status: "idle" | "playing" | "paused" | "stopped" | "completed";
      index: number;
      total: number;
    }
  | {
      type: "session.ended";
      sessionId: string;
      checklist: PostCallChecklist;
    }
  | {
      type: "error";
      message: string;
      code?: string;
    };

export {
  decodeFubQueryValue,
  fubContextCandidates,
  fubPersonName,
  fubPersonStage,
  parseFubPanelSearch,
  readRawQueryParam,
  type FubLeadContext,
} from "./fubContext.js";

export {
  GENERIC_CARD_HOLD_MS,
  SPECIFIC_CARD_HOLD_MS,
  cardHoldMs,
  isComplianceCoachingCard,
  isGenericCoachingCard,
  isSpecificCoachingCard,
  latestCoachingCardFromEvents,
  shouldReplaceCoachingCard,
  type CoachInputSource,
} from "./cardHold.js";

export const PROTOCOL_VERSION = 1 as const;

export const WS_PATH = "/ws";
