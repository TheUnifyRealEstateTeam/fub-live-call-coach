import { useEffect, useMemo, useRef, useState } from "react";
import type {
  CoachingCard,
  ConsentStatus,
  DemoScenario,
  PostCallChecklist,
  ServerMessage,
  TranscriptLine,
  UsState,
} from "@unify/shared";
import { CoachClient } from "./coachClient";

const QUICK_LINES = [
  "I already have an agent",
  "My house is worth $700k",
  "Talk to my spouse",
  "Take me off your list",
];

export function Workbench() {
  const [demos, setDemos] = useState<DemoScenario[]>([]);
  const [demoId, setDemoId] = useState("nj-price-callback");
  const [consent, setConsent] = useState<ConsentStatus | null>(null);
  const [acked, setAcked] = useState(false);
  const [lines, setLines] = useState<TranscriptLine[]>([]);
  const [card, setCard] = useState<CoachingCard | null>(null);
  const [status, setStatus] = useState("Ready");
  const [error, setError] = useState("");
  const [listening, setListening] = useState(false);
  const [typed, setTyped] = useState("");
  const [checklist, setChecklist] = useState<PostCallChecklist | null>(null);
  const clientRef = useRef<CoachClient | null>(null);
  const sessionRef = useRef<string | null>(null);
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const ackedRef = useRef(false);

  const lead = useMemo(() => demos.find((demo) => demo.id === demoId) ?? demos[0], [demos, demoId]);
  const state: UsState = lead?.state ?? "NJ";

  useEffect(() => {
    fetch("/api/demo-scripts")
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not load test leads.");
        return response.json() as Promise<DemoScenario[]>;
      })
      .then((data) => {
        setDemos(data);
        if (data[0]) setDemoId(data[0].id);
      })
      .catch((err: Error) => setError(err.message));
  }, []);

  useEffect(() => {
    if (!lead) return;
    fetch(`/api/consent/${lead.state}`)
      .then((response) => response.json())
      .then((data: ConsentStatus) => {
        setConsent(data);
        ackedRef.current = lead.state === "NJ";
        setAcked(lead.state === "NJ");
      })
      .catch(() => setError("Could not load consent rules for this lead."));
  }, [lead]);

  function onMessage(message: ServerMessage) {
    if (message.type === "session.started") {
      sessionRef.current = message.sessionId;
      setConsent(message.consent);
    }
    if (message.type === "consent.status") {
      ackedRef.current = message.acknowledged;
      setAcked(message.acknowledged);
    }
    if (message.type === "transcript.line") setLines((prev) => [...prev, message.line]);
    if (message.type === "coaching.card") setCard(message.card);
    if (message.type === "demo.status") setStatus(`Call ${message.status}`);
    if (message.type === "session.ended") {
      setChecklist(message.checklist);
      sessionRef.current = null;
      setListening(false);
      setStatus("Call ended");
    }
    if (message.type === "error") setError(message.message);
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
    if (!sessionRef.current) throw new Error("Call coaching did not start. Check the connection and try again.");
    return sessionRef.current;
  }

  async function activate(mode: "demo" | "live-mic") {
    if (!lead) {
      setError("Choose a Follow Up Boss lead first.");
      return;
    }
    if (lead.state === "PA" && !ackedRef.current) {
      setError("Pennsylvania requires the lead's consent before call coaching can listen.");
      return;
    }
    setError("");
    setLines([]);
    setCard(null);
    setChecklist(null);
    setStatus("Starting call coaching…");
    sessionRef.current = null;
    try {
      await client().send({
        type: "session.start",
        clientType: "web-dashboard",
        mode,
        state: lead.state,
        contactName: lead.contactName,
        contactId: lead.id,
        demoId: mode === "demo" ? lead.id : undefined,
      });
      const sessionId = await waitForSession();
      if (lead.state === "PA") {
        await client().send({ type: "consent.acknowledge", sessionId, state: "PA" });
      }
      if (mode === "demo") {
        await client().send({ type: "demo.control", sessionId, action: "play" });
        setStatus("Simulated call playing");
      } else {
        setStatus("Coaching active — tap an objection or use Live Mic");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Activate Call Coaching failed.");
      setStatus("Ready");
    }
  }

  function startRecognition() {
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor) {
      setError("Live Mic needs Chrome speech recognition. Use a quick objection button instead.");
      return;
    }
    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang = "en-US";
    recognition.onresult = (event) => {
      const text = event.results[event.results.length - 1][0].transcript;
      void sendLeadLine(text);
    };
    recognition.onerror = () => setError("Microphone capture failed. You can still type or tap an objection.");
    recognition.start();
    recognitionRef.current = recognition;
    setListening(true);
    setStatus("Listening on Live Mic");
  }

  async function sendLeadLine(text: string) {
    const sessionId = sessionRef.current;
    if (!sessionId) {
      setError("Click Activate Call Coaching before sending a lead line.");
      return;
    }
    try {
      await client().send({
        type: "transcript.utterance",
        sessionId,
        text,
        speaker: "lead",
        isFinal: true,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send that line.");
    }
  }

  async function stopCall() {
    recognitionRef.current?.stop();
    recognitionRef.current = null;
    setListening(false);
    if (sessionRef.current) {
      try {
        await client().send({ type: "session.stop", sessionId: sessionRef.current });
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not stop the call.");
      }
    }
  }

  async function acknowledgePa() {
    ackedRef.current = true;
    setAcked(true);
    setError("");
  }

  if (!lead) {
    return <main className="panel">{error || "Loading Follow Up Boss test leads…"}</main>;
  }

  return (
    <main className="workbench">
      <section className="fub-screen panel">
        <p className="eyebrow">Follow Up Boss contact</p>
        <label>
          Test lead
          <select
            value={lead.id}
            onChange={(event) => {
              setDemoId(event.target.value);
              setLines([]);
              setCard(null);
              setChecklist(null);
              setError("");
              setStatus("Ready");
            }}
          >
            {demos.map((demo) => (
              <option key={demo.id} value={demo.id}>
                {demo.contactName} · {demo.state}
              </option>
            ))}
          </select>
        </label>
        <h2>{lead.contactName}</h2>
        <dl className="lead-meta">
          <div><dt>Phone</dt><dd>{lead.phone}</dd></div>
          <div><dt>Email</dt><dd>{lead.email}</dd></div>
          <div><dt>State</dt><dd>{lead.state}</dd></div>
          <div><dt>Source</dt><dd>{lead.source}</dd></div>
          <div><dt>Stage</dt><dd>{lead.stage}</dd></div>
          <div><dt>Address</dt><dd>{lead.town}</dd></div>
        </dl>
        <p className="tags">{lead.tags.join(" · ")}</p>
        <div className="call-bar">
          <strong>FUB call bar</strong>
          <span>{status}</span>
        </div>
        <p className="hint">{lead.summary}</p>
      </section>

      <section className="coach-panel panel">
        <p className="eyebrow">Call Coach side panel</p>
        <h2>Coaching {lead.contactName}</h2>
        <p className="hint">
          {lead.state} · {lead.source} · {lead.stage}
        </p>
        {consent && lead.state === "PA" && (
          <div className="banner danger" role="alert">
            <strong>{consent.title}</strong>
            <p>{consent.message}</p>
            {!acked && (
              <button className="danger-btn" onClick={() => void acknowledgePa()}>
                Lead consented — allow capture
              </button>
            )}
          </div>
        )}
        {consent && lead.state === "NJ" && (
          <div className="banner info">
            <strong>{consent.title}</strong>
            <p>{consent.message}</p>
          </div>
        )}
        <div className="toolbar">
          <button className="primary" onClick={() => void activate("live-mic")}>
            Activate Call Coaching
          </button>
          <button className="primary" onClick={() => void activate("demo")}>
            Start demo call
          </button>
          <button
            className={listening ? "live on" : "live"}
            onClick={() => {
              void (async () => {
                if (!sessionRef.current) await activate("live-mic");
                if (sessionRef.current) startRecognition();
              })();
            }}
          >
            {listening ? "Live Mic on" : "Live Mic"}
          </button>
          <button onClick={() => void stopCall()}>Stop</button>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="quick">
          {QUICK_LINES.map((line) => (
            <button key={line} onClick={() => void sendLeadLine(line)}>
              {line}
            </button>
          ))}
        </div>
        <form
          className="typed"
          onSubmit={(event) => {
            event.preventDefault();
            if (!typed.trim()) return;
            void sendLeadLine(typed.trim());
            setTyped("");
          }}
        >
          <input value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="Type what the lead said" />
          <button type="submit">Send line</button>
        </form>
        <div className="split">
          <div>
            <h3>Live transcription</h3>
            <div className="transcript">
              {lines.length === 0 && <p className="muted">Activate coaching to start the transcript.</p>}
              {lines.map((line) => (
                <p key={line.id} className={`line ${line.speaker}`}>
                  <span>{line.speaker}</span>
                  {line.text}
                </p>
              ))}
            </div>
          </div>
          <div>
            <h3>Objection handling</h3>
            {!card && <p className="muted">Advice for this lead appears here as soon as they speak.</p>}
            {card && (
              <article className={`coach-card ${card.kind}`}>
                <p className="kicker">{card.detected}</p>
                <h3>
                  {card.frameworkName} · {card.frameworkStep}
                </h3>
                <ol>
                  {card.responses.map((response) => (
                    <li key={response}>{response}</li>
                  ))}
                </ol>
                <p><strong>Follow-up:</strong> {card.followUpQuestion}</p>
                <p className="tone">{card.tonalityCue}</p>
                {card.complianceNote && <p className="compliance">{card.complianceNote}</p>}
                {card.fubPrompt && <p className="fub">{card.fubPrompt}</p>}
              </article>
            )}
          </div>
        </div>
        {checklist && (
          <div className="checklist">
            <h3>Post-call Follow Up Boss checklist</h3>
            <p>{checklist.fubReminder}</p>
          </div>
        )}
      </section>
    </main>
  );
}
