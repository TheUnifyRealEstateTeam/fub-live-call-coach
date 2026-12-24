import { useEffect, useMemo, useRef, useState } from "react";
import {
  decodeFubQueryValue,
  parseFubPanelSearch,
  readRawQueryParam,
  type CoachInputSource,
  type CoachingCard,
  type ServerMessage,
  type UsState,
  shouldReplaceCoachingCard,
} from "@unify/shared";
import { CoachClient, getCoachSessionToken, restoreCoachSessionTokenFromHash, setCoachSessionToken } from "./coachClient";
import {
  startCallAudio,
  startResilientSpeech,
  type CallAudioSession,
  type CaptureMode,
  type SpeechSession,
} from "./callAudio";
import { SayCard } from "./SayCard";

const QUICK_OBJECTIONS: Array<{ label: string; line: string }> = [
  { label: "Have an agent", line: "I have an agent" },
  { label: "Just looking", line: "just looking around" },
  { label: "Send info", line: "send me some information" },
  { label: "Commission", line: "commission" },
  { label: "Zestimate", line: "zestimate" },
  { label: "Wait / timing", line: "want to wait" },
  { label: "FSBO", line: "fsbo" },
  { label: "Busy", line: "i'm busy" },
];

const MIC_BLOCKED_BANNER = "Follow Up Boss blocks mic access inside the sidebar.";
const EMPTY_BARS = [0, 0, 0, 0, 0, 0, 0];

function isMicBlockedError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = "name" in error ? String(error.name) : "";
  const message = "error" in error ? String((error as { error?: unknown }).error) : "";
  return (
    name === "NotAllowedError" ||
    name === "PermissionDeniedError" ||
    name === "SecurityError" ||
    message === "not-allowed" ||
    message === "service-not-allowed"
  );
}

function inEmbeddedFrame(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function microphoneAllowedByPolicy(): boolean {
  const doc = document as Document & {
    permissionsPolicy?: { allowsFeature?: (feature: string) => boolean };
    featurePolicy?: { allowsFeature?: (feature: string) => boolean };
  };
  try {
    if (typeof doc.permissionsPolicy?.allowsFeature === "function") {
      return doc.permissionsPolicy.allowsFeature("microphone");
    }
    if (typeof doc.featurePolicy?.allowsFeature === "function") {
      return doc.featurePolicy.allowsFeature("microphone");
    }
  } catch {
    return true;
  }
  return true;
}

function embedAuthFromLocation() {
  const search = window.location.search;
  return {
    context: decodeFubQueryValue(readRawQueryParam(search, "context")),
    signature: decodeFubQueryValue(readRawQueryParam(search, "signature")),
  };
}

function popoutSearch(): string {
  const raw = window.location.search.startsWith("?") ? window.location.search.slice(1) : window.location.search;
  const kept = raw
    .split("&")
    .filter((part) => part && !part.startsWith("popout=") && decodeFubQueryValue(part.split("=")[0] ?? "") !== "popout");
  kept.push("popout=1");
  return kept.join("&");
}

export function FubPanel() {
  const lead = useMemo(() => parseFubPanelSearch(window.location.search), []);
  const popout = useMemo(() => readRawQueryParam(window.location.search, "popout") === "1", []);
  const state: UsState = lead.state === "PA" ? "PA" : "NJ";
  const [acked, setAcked] = useState(state !== "PA");
  const [card, setCard] = useState<CoachingCard | null>(null);
  const [status, setStatus] = useState("Ready");
  const [error, setError] = useState("");
  const [listening, setListening] = useState(false);
  const [micBlocked, setMicBlocked] = useState(false);
  const [typed, setTyped] = useState("");
  const [aiRefinement, setAiRefinement] = useState(false);
  const [transcription, setTranscription] = useState(false);
  const [verified, setVerified] = useState(false);
  const [levels, setLevels] = useState<number[]>(EMPTY_BARS);
  const [pinned, setPinned] = useState(false);
  const [showUnlock, setShowUnlock] = useState(false);
  const [unlockPassword, setUnlockPassword] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const clientRef = useRef<CoachClient | null>(null);
  const sessionRef = useRef<string | null>(null);
  const recognitionRef = useRef<SpeechSession | null>(null);
  const audioRef = useRef<CallAudioSession | null>(null);
  const listeningRef = useRef(false);
  const captureModeRef = useRef<CaptureMode>("mic");
  const ackedRef = useRef(state !== "PA");
  const transcriptionRef = useRef(false);
  const cardRef = useRef<CoachingCard | null>(null);
  const pinnedRef = useRef(false);

  async function refreshStatus() {
    const token = getCoachSessionToken();
    try {
      const response = await fetch("/api/coach/status", {
        credentials: "include",
        headers: token ? { "X-Unify-Session": token } : undefined,
      });
      if (!response.ok) return;
      const data = (await response.json()) as { aiRefinement?: boolean; transcription?: boolean; verified?: boolean };
      setAiRefinement(Boolean(data.aiRefinement));
      setTranscription(Boolean(data.transcription));
      setVerified(Boolean(data.verified));
      transcriptionRef.current = Boolean(data.transcription);
    } catch {
      undefined;
    }
  }

  async function ensureFubSession() {
    restoreCoachSessionTokenFromHash();
    const { context, signature } = embedAuthFromLocation();
    if (context && signature) {
      try {
        const response = await fetch("/api/fub/session", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ context, signature }),
        });
        if (response.ok) {
          const data = (await response.json()) as { token?: string };
          if (data.token) setCoachSessionToken(data.token);
        }
      } catch {
        undefined;
      }
    }
    await refreshStatus();
  }

  useEffect(() => {
    document.body.classList.add("fub-panel-body");
    if (popout) document.body.classList.add("fub-popout-body");
    void ensureFubSession();
    return () => {
      document.body.classList.remove("fub-panel-body");
      document.body.classList.remove("fub-popout-body");
      stopCapture();
    };
  }, [popout]);

  function applyCard(next: CoachingCard, source: CoachInputSource = "manual") {
    if (
      !shouldReplaceCoachingCard(cardRef.current, next, {
        source,
        pinned: pinnedRef.current,
        now: Date.now(),
      })
    ) {
      return;
    }
    cardRef.current = next;
    setCard(next);
  }

  function onMessage(message: ServerMessage) {
    if (message.type === "session.started") sessionRef.current = message.sessionId;
    if (message.type === "coaching.card") applyCard(message.card, message.source ?? "manual");
    if (message.type === "demo.status") setStatus(message.status === "playing" ? "Listening..." : message.status);
    if (message.type === "error") setError(message.message);
    if (message.type === "session.ended") {
      sessionRef.current = null;
      stopCapture();
      setStatus("Ready");
    }
  }

  function client() {
    clientRef.current ??= new CoachClient(onMessage);
    return clientRef.current;
  }

  async function waitForSession() {
    const started = Date.now();
    while (!sessionRef.current && Date.now() - started < 4000) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    if (!sessionRef.current) throw new Error("Coaching did not start.");
    return sessionRef.current;
  }

  function stopCapture() {
    listeningRef.current = false;
    recognitionRef.current?.stop();
    recognitionRef.current = null;
    audioRef.current?.stop();
    audioRef.current = null;
    setListening(false);
    setLevels(EMPTY_BARS);
  }

  function handleMicBlocked() {
    stopCapture();
    setStatus("Ready");
    if (inEmbeddedFrame() || !popout) {
      setMicBlocked(true);
      setError("");
      return;
    }
    setError("Microphone access is needed for live coaching.");
  }

  async function activate(mode: "demo" | "live-mic", capture: CaptureMode = popout ? "tab-mic" : "mic") {
    if (state === "PA" && !ackedRef.current) {
      setError("Confirm Pennsylvania consent first.");
      return;
    }
    setError("");
    setMicBlocked(false);
    cardRef.current = null;
    setCard(null);
    pinnedRef.current = false;
    setPinned(false);
    sessionRef.current = null;
    stopCapture();
    try {
      await ensureFubSession();
      await client().send({
        type: "session.start",
        clientType: "web-dashboard",
        mode: capture === "tab-mic" ? "tab-capture" : mode,
        state,
        contactName: lead.name,
        contactId: lead.personId,
        demoId: mode === "demo" ? (state === "PA" ? "pa-home-value" : "nj-price-callback") : undefined,
      });
      const sessionId = await waitForSession();
      if (state === "PA") await client().send({ type: "consent.acknowledge", sessionId, state: "PA" });
      if (mode === "demo") {
        await client().send({ type: "demo.control", sessionId, action: "play" });
        setStatus("Listening...");
        setListening(true);
        listeningRef.current = true;
      } else {
        listeningRef.current = true;
        const started = await startListening(capture);
        if (started) {
          setStatus("Listening...");
          setListening(true);
        } else {
          stopCapture();
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start coaching.");
      stopCapture();
    }
  }

  async function startListening(capture: CaptureMode): Promise<boolean> {
    captureModeRef.current = capture;
    if (capture === "mic" && inEmbeddedFrame() && !microphoneAllowedByPolicy()) {
      handleMicBlocked();
      return false;
    }

    try {
      audioRef.current = await startCallAudio({
        mode: capture,
        onLevel: setLevels,
        onChunk: (blob) => {
          if (!transcriptionRef.current) return;
          void transcribeChunk(blob, capture === "tab-mic" ? "unknown" : "lead");
        },
      });
    } catch (err) {
      if (capture === "tab-mic") {
        setError(err instanceof Error ? err.message : "Could not capture Follow Up Boss call audio.");
        return startListening("mic");
      }
      if (isMicBlockedError(err) || inEmbeddedFrame()) {
        handleMicBlocked();
        return false;
      }
    }

    if (!transcriptionRef.current) {
      if (capture === "tab-mic") {
        setError("Call transcription needs a verified Follow Up Boss session. Mic fallback is listening for now.");
      }
      return startSpeechFallback();
    }
    if (!audioRef.current) return startSpeechFallback();
    return true;
  }

  function startSpeechFallback(): boolean {
    const recognition = startResilientSpeech({
      isActive: () => listeningRef.current,
      onPhrase: (text) => {
        void sendLine(text, "lead", "live-audio");
      },
      onBlocked: (event) => {
        if (isMicBlockedError(event)) handleMicBlocked();
      },
      onFatal: () => {
        stopCapture();
        setStatus("Ready");
        setError("Microphone capture failed. Tap an objection or type a short line.");
      },
    });
    if (!recognition) {
      setError("This browser cannot capture the microphone. Tap an objection or type a short line.");
      return false;
    }
    recognitionRef.current = recognition;
    return true;
  }

  async function unlockAi(event: { preventDefault: () => void }) {
    event.preventDefault();
    const password = unlockPassword.trim();
    if (!password || unlocking) return;
    setUnlocking(true);
    setError("");
    try {
      const response = await fetch("/api/admin/login", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = (await response.json()) as { ok?: boolean; token?: string; error?: string };
      if (!response.ok || !data.token) {
        setError(data.error || "That team password did not match.");
        return;
      }
      setCoachSessionToken(data.token);
      setUnlockPassword("");
      setShowUnlock(false);
      await refreshStatus();
      if (listeningRef.current) {
        const mode = captureModeRef.current;
        recognitionRef.current?.stop();
        recognitionRef.current = null;
        audioRef.current?.stop();
        audioRef.current = null;
        const restarted = await startListening(mode);
        if (restarted) {
          setStatus("Listening...");
          setListening(true);
        }
      }
    } catch {
      setError("Could not unlock AI refinement.");
    } finally {
      setUnlocking(false);
    }
  }

  async function transcribeChunk(blob: Blob, speaker: "lead" | "unknown") {
    try {
      const response = await fetch("/api/coach/transcribe", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": blob.type || "audio/webm",
          ...(getCoachSessionToken() ? { "X-Unify-Session": getCoachSessionToken() } : {}),
        },
        body: blob,
      });
      if (response.status === 401 || response.status === 503) {
        if (!recognitionRef.current && captureModeRef.current === "mic") startSpeechFallback();
        return;
      }
      if (response.status === 502) {
        setError("Could not transcribe that audio clip.");
        return;
      }
      if (!response.ok) return;
      const data = (await response.json()) as { text?: string };
      setError((current) => (current === "Could not transcribe that audio clip." ? "" : current));
      if (data.text) await sendLine(data.text, speaker, "live-audio");
    } catch {
      if (!recognitionRef.current && captureModeRef.current === "mic") startSpeechFallback();
    }
  }

  async function ensureSession() {
    if (sessionRef.current) return sessionRef.current;
    if (state === "PA" && !ackedRef.current) {
      setError("Confirm Pennsylvania consent first.");
      return null;
    }
    await client().send({
      type: "session.start",
      clientType: "web-dashboard",
      mode: "live-mic",
      state,
      contactName: lead.name,
      contactId: lead.personId,
    });
    const sessionId = await waitForSession();
    if (state === "PA") await client().send({ type: "consent.acknowledge", sessionId, state: "PA" });
    return sessionId;
  }

  async function sendLine(
    text: string,
    speaker: "lead" | "unknown" = "lead",
    source: CoachInputSource = "manual",
  ) {
    try {
      const sessionId = await ensureSession();
      if (!sessionId) {
        setError("Activate Call Coaching first.");
        return;
      }
      await client().send({
        type: "transcript.utterance",
        sessionId,
        text,
        speaker,
        isFinal: true,
        source,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not coach that line.");
    }
  }

  function popOutLiveMic() {
    const token = getCoachSessionToken();
    const hash = token ? `#session=${encodeURIComponent(token)}` : "";
    window.open(`/fub-panel?${popoutSearch()}${hash}`, "unify-live-mic", "popup=yes,width=380,height=680");
  }

  const modeLabel = aiRefinement ? "AI refinement on" : transcription ? "Call transcription on" : "Saved scripts only";

  return (
    <main className={`fub-embed${popout ? " popout" : ""}`}>
      <header>
        <strong>{lead.name}</strong>
        <span className="pill">
          {state}
          {lead.stage ? ` · ${lead.stage}` : ""}
        </span>
      </header>
      {!verified ? (
        <div className="unlock-row">
          <button type="button" className="mode-pill" onClick={() => setShowUnlock((value) => !value)}>
            {modeLabel}
          </button>
          <button type="button" className="linkish unlock-ai" onClick={() => setShowUnlock((value) => !value)}>
            Unlock AI
          </button>
        </div>
      ) : (
        <p className={`mode-pill${aiRefinement || transcription ? " ai" : ""}`}>{modeLabel}</p>
      )}
      {showUnlock && !verified && (
        <form className="unlock-form" onSubmit={(event) => void unlockAi(event)}>
          <input
            type="password"
            value={unlockPassword}
            onChange={(event) => setUnlockPassword(event.target.value)}
            placeholder="Team password"
            aria-label="Team password"
            autoComplete="current-password"
          />
          <button type="submit" disabled={unlocking}>
            {unlocking ? "Unlocking..." : "Unlock"}
          </button>
        </form>
      )}
      {state === "PA" && (
        <label className="consent-check">
          <input
            type="checkbox"
            checked={acked}
            onChange={(event) => {
              ackedRef.current = event.target.checked;
              setAcked(event.target.checked);
            }}
          />
          PA consent confirmed
        </label>
      )}
      <button className="primary wide" onClick={() => void activate("live-mic", popout ? "tab-mic" : "mic")}>
        {popout ? "Listen to Call (Tab + Mic)" : "Activate Call Coaching"}
      </button>
      {popout && (
        <button className="wide" onClick={() => void activate("live-mic", "mic")}>
          Mic Only
        </button>
      )}
      {!popout && (
        <button className="wide" onClick={popOutLiveMic}>
          Pop Out Live Mic
        </button>
      )}
      {popout && (
        <p className="hint compact-hint">Share the Follow Up Boss tab and turn on tab audio so the client can be heard.</p>
      )}
      {micBlocked && (
        <p className="mic-banner" role="alert">
          {MIC_BLOCKED_BANNER}
        </p>
      )}
      <p className="listen-status">
        <span className={listening ? "dot on" : "dot"} />
        {listening ? "Listening..." : status}
        {listening && (
          <span className="level-bars" aria-hidden="true">
            {levels.map((level, index) => (
              <span key={index} className="level-bar" style={{ transform: `scaleY(${Math.max(0.18, level)})` }} />
            ))}
          </span>
        )}
      </p>
      {error && <p className="error">{error}</p>}
      <SayCard
        card={card}
        pinned={pinned}
        onTogglePin={() => {
          pinnedRef.current = !pinnedRef.current;
          setPinned(pinnedRef.current);
        }}
      />
      <div className="quick always">
        {QUICK_OBJECTIONS.map((item) => (
          <button key={item.label} onClick={() => void sendLine(item.line)}>
            {item.label}
          </button>
        ))}
      </div>
      <form
        className="typed compact"
        onSubmit={(event) => {
          event.preventDefault();
          const line = typed.trim();
          if (!line) return;
          void sendLine(line);
          setTyped("");
        }}
      >
        <input
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          placeholder="already has agent"
          aria-label="Type a short lead line"
        />
      </form>
    </main>
  );
}
