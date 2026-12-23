import { useEffect, useMemo, useRef, useState } from "react";
import { parseFubPanelSearch, type CoachingCard, type ServerMessage, type UsState } from "@unify/shared";
import { CoachClient } from "./coachClient";
import { SayCard } from "./SayCard";

const QUICK_LINES = ["I already have an agent", "Talk to my spouse", "Take me off your list"];

export function FubPanel() {
  const lead = useMemo(() => parseFubPanelSearch(window.location.search), []);
  const state: UsState = lead.state === "PA" ? "PA" : "NJ";
  const [acked, setAcked] = useState(state !== "PA");
  const [card, setCard] = useState<CoachingCard | null>(null);
  const [status, setStatus] = useState("Ready");
  const [error, setError] = useState("");
  const [listening, setListening] = useState(false);
  const [showTests, setShowTests] = useState(false);
  const clientRef = useRef<CoachClient | null>(null);
  const sessionRef = useRef<string | null>(null);
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const ackedRef = useRef(state !== "PA");

  useEffect(() => {
    document.body.classList.add("fub-panel-body");
    return () => document.body.classList.remove("fub-panel-body");
  }, []);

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

  async function activate(mode: "demo" | "live-mic") {
    if (state === "PA" && !ackedRef.current) {
      setError("Confirm Pennsylvania consent first.");
      return;
    }
    setError("");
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
        setStatus("Listening...");
        setListening(true);
        startMic();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start coaching.");
      setListening(false);
    }
  }

  function startMic() {
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor) return;
    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang = "en-US";
    recognition.onresult = (event) => {
      const text = event.results[event.results.length - 1][0].transcript;
      void sendLine(text);
    };
    recognition.start();
    recognitionRef.current = recognition;
  }

  async function sendLine(text: string) {
    if (!sessionRef.current) {
      await activate("live-mic");
    }
    if (!sessionRef.current) {
      setError("Activate Call Coaching first.");
      return;
    }
    await client().send({
      type: "transcript.utterance",
      sessionId: sessionRef.current,
      text,
      speaker: "lead",
      isFinal: true,
    });
  }

  return (
    <main className="fub-embed">
      <header>
        <strong>{lead.name}</strong>
        <span className="pill">{state}{lead.stage ? ` · ${lead.stage}` : ""}</span>
      </header>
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
      <p className="listen-status">
        <span className={listening ? "dot on" : "dot"} />
        {listening ? "Listening..." : status}
      </p>
      {error && <p className="error">{error}</p>}
      <SayCard card={card} />
      <button className="linkish" onClick={() => setShowTests((value) => !value)}>
        {showTests ? "Hide test lines" : "Test lines"}
      </button>
      {showTests && (
        <div className="quick">
          <button onClick={() => void activate("demo")}>Start demo call</button>
          {QUICK_LINES.map((line) => (
            <button key={line} onClick={() => void sendLine(line)}>
              {line}
            </button>
          ))}
        </div>
      )}
    </main>
  );
}
