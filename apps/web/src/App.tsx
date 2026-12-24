import { useEffect, useMemo, useRef, useState } from "react";
import { Workbench } from "./Workbench";
import type {
  CoachingCard,
  ConsentStatus,
  DemoScenario,
  Playbook,
  PostCallChecklist,
  ServerMessage,
  TranscriptLine,
  UsState,
} from "@unify/shared";

type Tab = "coach" | "playbooks" | "clients";

const emptyDraft = (): Partial<Playbook> => ({
  name: "",
  kind: "objection",
  category: "custom",
  frameworkName: "",
  frameworkStep: "",
  triggers: [],
  responses: ["", ""],
  followUpQuestion: "",
  tonalityCue: "",
  enabled: true,
  priority: 50,
});

function wsUrl() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}/ws`;
}

export function App() {
  const [tab, setTab] = useState<Tab>("coach");
  return (
    <div className="app">
      <header className="topbar">
        <div>
          <p className="eyebrow">Unify Real Estate Team, brokered by eXp Realty</p>
          <h1>Live Call Coach</h1>
          <p className="sub">NJ & PA · Follow Up Boss · (609) 757-9647</p>
        </div>
        <nav>
          <button className={tab === "coach" ? "active" : ""} onClick={() => setTab("coach")}>
            Live Coach
          </button>
          <button className={tab === "playbooks" ? "active" : ""} onClick={() => setTab("playbooks")}>
            Playbooks
          </button>
          <button className={tab === "clients" ? "active" : ""} onClick={() => setTab("clients")}>
            Extension & Mobile
          </button>
        </nav>
      </header>
      {tab === "coach" && <Workbench />}
      {tab === "playbooks" && <PlaybookManager />}
      {tab === "clients" && <ClientsTab />}
    </div>
  );
}

function LiveCoach() {
  const [state, setState] = useState<UsState>("NJ");
  const [contactName, setContactName] = useState("Robert Hale");
  const [demos, setDemos] = useState<DemoScenario[]>([]);
  const [demoId, setDemoId] = useState("nj-price-callback");
  const [consent, setConsent] = useState<ConsentStatus | null>(null);
  const [acked, setAcked] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [lines, setLines] = useState<TranscriptLine[]>([]);
  const [card, setCard] = useState<CoachingCard | null>(null);
  const [demoStatus, setDemoStatus] = useState("idle");
  const [listening, setListening] = useState(false);
  const [checklist, setChecklist] = useState<PostCallChecklist | null>(null);
  const [error, setError] = useState("");
  const socketRef = useRef<WebSocket | null>(null);
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const sessionRef = useRef<string | null>(null);
  const ackedRef = useRef(false);

  useEffect(() => {
    fetch("/api/demo-scripts")
      .then((r) => r.json())
      .then((data: DemoScenario[]) => {
        setDemos(data);
        if (data[0]) setDemoId(data[0].id);
      })
      .catch(() => setError("Could not load demo scripts."));
  }, []);

  useEffect(() => {
    fetch(`/api/consent/${state}`)
      .then((r) => r.json())
      .then((data: ConsentStatus) => {
        setConsent(data);
        ackedRef.current = state === "NJ";
        setAcked(state === "NJ");
      });
  }, [state]);

  const selectedDemo = useMemo(() => demos.find((d) => d.id === demoId), [demos, demoId]);

  function connect(): Promise<WebSocket> {
    if (socketRef.current && socketRef.current.readyState === WebSocket.OPEN) {
      return Promise.resolve(socketRef.current);
    }
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(wsUrl());
      socketRef.current = socket;
      socket.onopen = () => {
        socket.send(JSON.stringify({ type: "hello", clientType: "web-dashboard" }));
        resolve(socket);
      };
      socket.onerror = () => reject(new Error("WebSocket failed"));
      socket.onmessage = (event) => {
        const msg = JSON.parse(event.data) as ServerMessage;
        if (msg.type === "session.started") {
          sessionRef.current = msg.sessionId;
          setSessionId(msg.sessionId);
          setConsent(msg.consent);
        }
        if (msg.type === "consent.status") {
          ackedRef.current = msg.acknowledged;
          setAcked(msg.acknowledged);
        }
        if (msg.type === "transcript.line") setLines((prev) => [...prev, msg.line]);
        if (msg.type === "coaching.card") setCard(msg.card);
        if (msg.type === "demo.status") setDemoStatus(msg.status);
        if (msg.type === "session.ended") {
          setChecklist(msg.checklist);
          sessionRef.current = null;
          setSessionId(null);
          setListening(false);
        }
        if (msg.type === "error") setError(msg.message);
      };
    });
  }

  async function startSession(mode: "demo" | "live-mic") {
    setError("");
    setLines([]);
    setCard(null);
    setChecklist(null);
    const socket = await connect();
    socket.send(
      JSON.stringify({
        type: "session.start",
        clientType: "web-dashboard",
        mode,
        state,
        contactName,
        demoId: mode === "demo" ? demoId : undefined,
      }),
    );
  }

  async function waitForSession(): Promise<string> {
    if (sessionRef.current) return sessionRef.current;
    await startSession("demo");
    const started = Date.now();
    while (!sessionRef.current && Date.now() - started < 3000) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    if (!sessionRef.current) throw new Error("Session did not start");
    return sessionRef.current;
  }

  async function acknowledgePa() {
    const sid = await waitForSession();
    socketRef.current?.send(JSON.stringify({ type: "consent.acknowledge", sessionId: sid, state: "PA" }));
    ackedRef.current = true;
    setAcked(true);
  }

  function demoControl(action: "play" | "pause" | "resume" | "stop" | "restart") {
    const sid = sessionRef.current;
    if (!sid || !socketRef.current) return;
    socketRef.current.send(JSON.stringify({ type: "demo.control", sessionId: sid, action }));
  }

  async function playDemo() {
    if (state === "PA" && !ackedRef.current) {
      setError("Acknowledge Pennsylvania consent before playing a PA demo.");
      return;
    }
    const sid = await waitForSession();
    if (state === "PA" && ackedRef.current) {
      socketRef.current?.send(JSON.stringify({ type: "consent.acknowledge", sessionId: sid, state: "PA" }));
    }
    demoControl("play");
  }

  async function startMic() {
    if (state === "PA" && !ackedRef.current) {
      setError("Acknowledge Pennsylvania consent before Live Mic capture.");
      return;
    }
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor) {
      setError("This browser does not support Speech Recognition. Use Chrome on desktop.");
      return;
    }
    await startSession("live-mic");
    const startedAt = Date.now();
    while (!sessionRef.current && Date.now() - startedAt < 3000) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-US";
    recognition.onresult = (event) => {
      const result = event.results[event.results.length - 1];
      const text = result[0].transcript;
      const sid = sessionRef.current;
      if (!socketRef.current || !sid) return;
      socketRef.current.send(
        JSON.stringify({
          type: "transcript.utterance",
          sessionId: sid,
          text,
          speaker: "unknown",
          isFinal: result.isFinal,
          source: "live-audio",
        }),
      );
    };
    recognition.onend = () => {
      if (listening) recognition.start();
    };
    recognition.start();
    recognitionRef.current = recognition;
    setListening(true);
  }

  function stopAll() {
    recognitionRef.current?.stop();
    recognitionRef.current = null;
    setListening(false);
    if (sessionRef.current && socketRef.current) {
      socketRef.current.send(JSON.stringify({ type: "session.stop", sessionId: sessionRef.current }));
    }
  }

  return (
    <main className="coach">
      {consent && state === "PA" && (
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
      {consent && state === "NJ" && (
        <div className="banner info">
          <strong>{consent.title}</strong>
          <p>{consent.message}</p>
        </div>
      )}

      <section className="controls">
        <label>
          Contact
          <input value={contactName} onChange={(e) => setContactName(e.target.value)} />
        </label>
        <label>
          State
          <select
            value={state}
            onChange={(e) => {
              const next = e.target.value as UsState;
              setState(next);
              setLines([]);
              setCard(null);
              setChecklist(null);
              setError("");
              setDemoStatus("idle");
              const match = demos.find((d) => d.state === next);
              if (match) {
                setDemoId(match.id);
                setContactName(match.contactName);
              }
            }}
          >
            <option value="NJ">New Jersey</option>
            <option value="PA">Pennsylvania</option>
          </select>
        </label>
        <label>
          Demo scenario
          <select
            value={demoId}
            onChange={(e) => {
              const next = demos.find((d) => d.id === e.target.value);
              setDemoId(e.target.value);
              setLines([]);
              setCard(null);
              setChecklist(null);
              setError("");
              setDemoStatus("idle");
              if (next) {
                setState(next.state);
                setContactName(next.contactName);
              }
            }}
          >
            {demos.map((demo) => (
              <option key={demo.id} value={demo.id}>
                {demo.title}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section className="toolbar">
        <button onClick={() => void startSession("demo")}>Arm Demo</button>
        <button className="primary" onClick={() => void playDemo()}>
          Play
        </button>
        <button
          onClick={() => demoControl(demoStatus === "paused" ? "resume" : "pause")}
        >
          {demoStatus === "paused" ? "Resume" : "Pause"}
        </button>
        <button
          onClick={() => {
            setLines([]);
            setCard(null);
            setChecklist(null);
            demoControl("restart");
          }}
        >
          Restart
        </button>
        <button
          onClick={() => {
            stopAll();
            setDemoStatus("stopped");
          }}
        >
          Stop
        </button>
        <button className={listening ? "live on" : "live"} onClick={() => void startMic()}>
          {listening ? "Live Mic on" : "Live Mic Mode"}
        </button>
        <span className="status">Demo: {demoStatus}</span>
      </section>
      {selectedDemo && <p className="hint">{selectedDemo.summary}</p>}
      {error && <p className="error">{error}</p>}

      <section className="split">
        <div className="panel">
          <h2>Live transcript</h2>
          <div className="transcript">
            {lines.length === 0 && <p className="muted">Transcript lines appear here during Demo or Live Mic.</p>}
            {lines.map((line) => (
              <p key={line.id} className={`line ${line.speaker}`}>
                <span>{line.speaker}</span>
                {line.text}
              </p>
            ))}
          </div>
        </div>
        <div className="panel card-panel">
          <h2>Coaching card</h2>
          {!card && <p className="muted">Speak an objection or play a demo. A card should land in about a second.</p>}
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
              <p>
                <strong>Follow-up:</strong> {card.followUpQuestion}
              </p>
              <p className="tone">{card.tonalityCue}</p>
              {card.complianceNote && <p className="compliance">{card.complianceNote}</p>}
              {card.fubPrompt && <p className="fub">{card.fubPrompt}</p>}
            </article>
          )}
        </div>
      </section>

      {checklist && (
        <section className="panel checklist">
          <h2>Post-call Follow Up Boss checklist</h2>
          <p>{checklist.fubReminder}</p>
          <p>{checklist.disposition}</p>
          <label>
            Motivation
            <input placeholder="Why they might move" />
          </label>
          <label>
            Timeline
            <input placeholder="When they might move" />
          </label>
          <label>
            Destination
            <input placeholder="Where they would go" />
          </label>
          <label>
            Representation status
            <input placeholder="None / talking / signed / listed" />
          </label>
          <label>
            Next action
            <input placeholder="Callback, agent appointment, nurture, DNC, or respect listing" />
          </label>
          <label>
            Next action date
            <input placeholder="Date to follow up in Follow Up Boss" />
          </label>
        </section>
      )}
    </main>
  );
}

function PlaybookManager() {
  const [items, setItems] = useState<Playbook[]>([]);
  const [selected, setSelected] = useState<Playbook | null>(null);
  const [draft, setDraft] = useState<Partial<Playbook>>(emptyDraft());
  const [feedback, setFeedback] = useState("");
  const [adminReady, setAdminReady] = useState(false);
  const [passwordConfigured, setPasswordConfigured] = useState(false);
  const [passwordSession, setPasswordSession] = useState(false);
  const [password, setPassword] = useState("");

  async function refresh() {
    const data = (await fetch("/api/playbooks").then((r) => r.json())) as Playbook[];
    setItems(data);
  }

  useEffect(() => {
    void refresh();
    void fetch("/api/admin/session", { credentials: "include" })
      .then((response) => response.json())
      .then((data: { admin?: boolean; passwordConfigured?: boolean; passwordSession?: boolean }) => {
        setAdminReady(Boolean(data.admin));
        setPasswordConfigured(Boolean(data.passwordConfigured));
        setPasswordSession(Boolean(data.passwordSession));
      })
      .catch(() => undefined);
  }, []);

  async function signIn() {
    const response = await fetch("/api/admin/login", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    if (!response.ok) {
      setFeedback("Team admin sign-in failed.");
      return;
    }
    setAdminReady(true);
    setPasswordSession(true);
    setPassword("");
    setFeedback("Signed in. Playbook edits are unlocked.");
  }

  function edit(item: Playbook) {
    setSelected(item);
    setDraft(item);
    setFeedback("");
  }

  async function save() {
    const payload = {
      ...draft,
      triggers: typeof draft.triggers === "string" ? String(draft.triggers).split(",").map((s) => s.trim()) : draft.triggers,
      responses: (draft.responses ?? []).filter(Boolean),
    };
    const url = selected ? `/api/playbooks/${selected.id}` : "/api/playbooks";
    const method = selected ? "PUT" : "POST";
    const res = await fetch(url, {
      method,
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.status === 401) {
      setFeedback("Sign in to save playbooks.");
      return;
    }
    if (res.status === 403) {
      setFeedback("Only the team can edit playbooks.");
      return;
    }
    if (!res.ok) {
      setFeedback("Save failed.");
      return;
    }
    const saved = (await res.json()) as Playbook;
    setFeedback(`Saved “${saved.name}”. Live coaching will use this immediately.`);
    setSelected(saved);
    await refresh();
  }

  async function addNew() {
    setSelected(null);
    setDraft(emptyDraft());
    setFeedback("");
  }

  return (
    <main className="playbooks">
      <aside>
        <button className="primary" onClick={() => void addNew()}>
          Add playbook
        </button>
        {items.map((item) => (
          <button key={item.id} className={selected?.id === item.id ? "active" : ""} onClick={() => edit(item)}>
            <strong>{item.name}</strong>
            <span>
              {item.kind} · {item.category}
            </span>
          </button>
        ))}
      </aside>
      <section className="panel editor">
        <h2>{selected ? "Edit playbook" : "New playbook"}</h2>
        {passwordConfigured && !passwordSession && (
          <label>
            Team admin password
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
            />
            <button className="primary" onClick={() => void signIn()}>
              Sign in to edit
            </button>
          </label>
        )}
        {feedback && <p className="ok">{feedback}</p>}
        <label>
          Name
          <input value={draft.name ?? ""} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </label>
        <label>
          Kind
          <select
            value={draft.kind ?? "objection"}
            onChange={(e) => setDraft({ ...draft, kind: e.target.value as Playbook["kind"] })}
          >
            <option value="framework">framework</option>
            <option value="objection">objection</option>
            <option value="script">script</option>
            <option value="stage">stage</option>
          </select>
        </label>
        <label>
          Framework name
          <input
            value={draft.frameworkName ?? ""}
            onChange={(e) => setDraft({ ...draft, frameworkName: e.target.value })}
          />
        </label>
        <label>
          Framework step
          <input
            value={draft.frameworkStep ?? ""}
            onChange={(e) => setDraft({ ...draft, frameworkStep: e.target.value })}
          />
        </label>
        <label>
          Triggers (comma separated)
          <input
            value={(draft.triggers ?? []).join(", ")}
            onChange={(e) => setDraft({ ...draft, triggers: e.target.value.split(",").map((s) => s.trim()) })}
          />
        </label>
        <label>
          Response 1
          <textarea
            value={draft.responses?.[0] ?? ""}
            onChange={(e) => {
              const responses = [...(draft.responses ?? ["", ""])];
              responses[0] = e.target.value;
              setDraft({ ...draft, responses });
            }}
          />
        </label>
        <label>
          Response 2
          <textarea
            value={draft.responses?.[1] ?? ""}
            onChange={(e) => {
              const responses = [...(draft.responses ?? ["", ""])];
              responses[1] = e.target.value;
              setDraft({ ...draft, responses });
            }}
          />
        </label>
        <label>
          Response 3
          <textarea
            value={draft.responses?.[2] ?? ""}
            onChange={(e) => {
              const responses = [...(draft.responses ?? ["", "", ""])];
              responses[2] = e.target.value;
              setDraft({ ...draft, responses });
            }}
          />
        </label>
        <label>
          Follow-up question
          <input
            value={draft.followUpQuestion ?? ""}
            onChange={(e) => setDraft({ ...draft, followUpQuestion: e.target.value })}
          />
        </label>
        <label>
          Tonality / compliance cue
          <textarea
            value={draft.tonalityCue ?? ""}
            onChange={(e) => setDraft({ ...draft, tonalityCue: e.target.value })}
          />
        </label>
        <button className="primary" onClick={() => void save()}>
          Save
        </button>
      </section>
    </main>
  );
}

function ClientsTab() {
  return (
    <main className="panel docs">
      <h2>Test inside Follow Up Boss</h2>
      <h3>Chrome Side Panel</h3>
      <p>Fastest right now. Works on any Follow Up Boss contact page.</p>
      <p>
        <a className="download" href="/api/extension/download">
          Download Chrome Extension (.zip)
        </a>
      </p>
      <ol>
        <li>Unzip the download.</li>
        <li>Open <code>chrome://extensions</code>.</li>
        <li>Turn Developer mode ON.</li>
        <li>Click Load unpacked and choose the unzipped folder.</li>
      </ol>
      <p>
        After loading it, open a Follow Up Boss contact. The side panel reads that lead from the page, then Activate Call
        Coaching starts listening and shows the advice. The backend URL defaults to this published coach,
        https://unify-call-coach.apps.grok.bot, and can be changed in the panel. Lead name, contact id, and call lines go
        only to that coach. Pennsylvania leads still need the red consent confirmation first.
      </p>
      <h3>Native Follow Up Boss Embedded App</h3>
      <p>
        Register <code>https://unify-call-coach.apps.grok.bot/fub-panel</code> as a Follow Up Boss Embedded App. Open a
        contact and the right-hand sidebar loads that panel with the lead already filled in.
      </p>
      <h2>Mobile and Twilio readiness</h2>
      <p>
        A React Native / iOS / Android client or Twilio Media Streams worker can join the same <code>/ws</code> protocol.
        Send <code>clientType: "mobile-app"</code> or <code>clientType: "twilio-stream"</code>, then stream{" "}
        <code>transcript.utterance</code> events. Coaching cards, consent, and playbooks stay on this backend. See{" "}
        <code>docs/mobile-expansion.md</code>.
      </p>
    </main>
  );
}
