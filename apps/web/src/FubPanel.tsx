import { useEffect, useMemo, useRef, useState } from "react";
import { parseFubPanelSearch, type CoachingCard, type ServerMessage, type UsState } from "@unify/shared";
import { CoachClient, getCoachSessionToken, restoreCoachSessionTokenFromHash, setCoachSessionToken } from "./coachClient";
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

export function FubPanel() {
  const lead = useMemo(() => parseFubPanelSearch(window.location.search), []);
  const popout = useMemo(() => new URLSearchParams(window.location.search).get("popout") === "1", []);
  const state: UsState = lead.state === "PA" ? "PA" : "NJ";
  const [acked, setAcked] = useState(state !== "PA");
  const [card, setCard] = useState<CoachingCard | null>(null);
  const [status, setStatus] = useState("Ready");
  const [error, setError] = useState("");
  const [listening, setListening] = useState(false);
  const [micBlocked, setMicBlocked] = useState(false);
  const [typed, setTyped] = useState("");
  const [aiRefinement, setAiRefinement] = useState(false);
  const clientRef = useRef<CoachClient | null>(null);
  const sessionRef = useRef<string | null>(null);
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const ackedRef = useRef(state !== "PA");

  useEffect(() => {
    document.body.classList.add("fub-panel-body");
    if (popout) document.body.classList.add("fub-popout-body");
    restoreCoachSessionTokenFromHash();
    const params = new URLSearchParams(window.location.search);
    const context = params.get("context") ?? "";
    const signature = params.get("signature") ?? "";
    const refreshStatus = () => {
      const token = getCoachSessionToken();
      void fetch("/api/coach/status", {
        credentials: "include",
        headers: token ? { "X-Unify-Session": token } : undefined,
      })
        .then(async (response) => {
          if (!response.ok) return;
          const data = (await response.json()) as { aiRefinement?: boolean };
          setAiRefinement(Boolean(data.aiRefinement));
        })
        .catch(() => undefined);
    };
    if (context && signature) {
      void fetch("/api/fub/session", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ context, signature }),
      })
        .then(async (response) => {
          if (!response.ok) return;
          const data = (await response.json()) as { token?: string };
          if (data.token) setCoachSessionToken(data.token);
        })
        .catch(() => undefined)
        .finally(() => refreshStatus());
    } else {
      refreshStatus();
    }
    return () => {
      document.body.classList.remove("fub-panel-body");
      document.body.classList.remove("fub-popout-body");
    };
  }, [popout]);

  function onMessage(message: ServerMessage) {
    if (message.type === "session.started") sessionRef.current = message.sessionId;
    if (message.type === "coaching.card") setCard(message.card);
    if (message.type === "demo.status") setStatus(message.status === "playing" ? "Listening..." : message.status);
    if (message.type === "error") setError(message.message);
    if (message.type === "session.ended") {
      sessionRef.current = null;
      setListening(false);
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

  function stopMic() {
    recognitionRef.current?.stop();
    recognitionRef.current = null;
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.stop();
      recorderRef.current.stream.getTracks().forEach((track) => track.stop());
    }
    recorderRef.current = null;
    setListening(false);
  }

  function handleMicBlocked() {
    stopMic();
    setStatus("Ready");
    if (inEmbeddedFrame() || !popout) {
      setMicBlocked(true);
      setError("");
      return;
    }
    setError("Microphone access is needed for live coaching.");
  }

  async function activate(mode: "demo" | "live-mic") {
    if (state === "PA" && !ackedRef.current) {
      setError("Confirm Pennsylvania consent first.");
      return;
    }
    setError("");
    setMicBlocked(false);
    setCard(null);
    sessionRef.current = null;
    try {
      await client().send({
        type: "session.start",
        clientType: "web-dashboard",
        mode,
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
      } else {
        const started = await startMic();
        if (started) {
          setStatus("Listening...");
          setListening(true);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start coaching.");
      setListening(false);
    }
  }

  async function startMic(): Promise<boolean> {
    if (inEmbeddedFrame() && !microphoneAllowedByPolicy()) {
      handleMicBlocked();
      return false;
    }
    if (navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((track) => track.stop());
      } catch (err) {
        if (isMicBlockedError(err) || inEmbeddedFrame()) {
          handleMicBlocked();
          return false;
        }
        setError("Microphone access is needed for live coaching.");
        setListening(false);
        setStatus("Ready");
        return false;
      }
    }

    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor) {
      return startRecorder();
    }
    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang = "en-US";
    recognition.onresult = (event) => {
      const text = event.results[event.results.length - 1][0].transcript;
      void sendLine(text);
    };
    recognition.onerror = (event) => {
      if (isMicBlockedError(event)) {
        handleMicBlocked();
        return;
      }
      stopMic();
      setStatus("Ready");
      setError("Microphone capture failed. Tap an objection or type a short line.");
    };
    try {
      recognition.start();
    } catch (err) {
      if (isMicBlockedError(err)) {
        handleMicBlocked();
        return false;
      }
      setError("Microphone capture failed. Tap an objection or type a short line.");
      return false;
    }
    recognitionRef.current = recognition;
    return true;
  }

  async function startRecorder(): Promise<boolean> {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("This browser cannot capture the microphone. Tap an objection or type a short line.");
      return false;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (event) => {
        if (event.data.size === 0) return;
        void fetch("/api/coach/transcribe", {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": event.data.type || "audio/webm",
            ...(getCoachSessionToken() ? { "X-Unify-Session": getCoachSessionToken() } : {}),
          },
          body: event.data,
        })
          .then(async (response) => {
            if (!response.ok) return;
            const data = (await response.json()) as { text?: string };
            if (data.text) await sendLine(data.text);
          })
          .catch(() => undefined);
      };
      recorder.start(2500);
      recorderRef.current = recorder;
      return true;
    } catch (err) {
      if (isMicBlockedError(err)) {
        handleMicBlocked();
        return false;
      }
      setError("Microphone access is needed for live coaching.");
      return false;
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

  async function sendLine(text: string) {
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
        speaker: "lead",
        isFinal: true,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not coach that line.");
    }
  }

  function popOutLiveMic() {
    const params = new URLSearchParams(window.location.search);
    params.set("popout", "1");
    if (lead.name && lead.name !== "Open lead") params.set("name", lead.name);
    if (lead.state) params.set("state", lead.state);
    if (lead.personId) params.set("personId", lead.personId);
    if (lead.stage) params.set("stage", lead.stage);
    const token = getCoachSessionToken();
    const hash = token ? `#session=${encodeURIComponent(token)}` : "";
    window.open(
      `/fub-panel?${params.toString()}${hash}`,
      "unify-live-mic",
      "popup=yes,width=380,height=640",
    );
  }

  return (
    <main className={`fub-embed${popout ? " popout" : ""}`}>
      <header>
        <strong>{lead.name}</strong>
        <span className="pill">{state}{lead.stage ? ` · ${lead.stage}` : ""}</span>
      </header>
      <p className={`mode-pill${aiRefinement ? " ai" : ""}`}>
        {aiRefinement ? "AI refinement on" : "Saved scripts only"}
      </p>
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
      <button className="primary wide" onClick={() => void activate("live-mic")}>
        Activate Call Coaching
      </button>
      {!popout && (
        <button className="wide" onClick={popOutLiveMic}>
          Pop Out Live Mic
        </button>
      )}
      {micBlocked && (
        <p className="mic-banner" role="alert">
          {MIC_BLOCKED_BANNER}
        </p>
      )}
      <p className="listen-status">
        <span className={listening ? "dot on" : "dot"} />
        {listening ? "Listening..." : status}
      </p>
      {error && <p className="error">{error}</p>}
      <SayCard card={card} />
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
