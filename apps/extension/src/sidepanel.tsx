import React, { useEffect, useRef, useState } from "react";
import ReactDOM from "react-dom/client";
import type { CoachingCard, ConsentStatus, DemoScenario, ServerMessage, TranscriptLine, UsState } from "@unify/shared";
import "./sidepanel.css";

function SidePanel() {
  const [backend, setBackend] = useState("https://unify-call-coach.apps.grok.bot");
  const [state, setState] = useState<UsState>("NJ");
  const [contact, setContact] = useState({
    contactId: "",
    name: "",
    url: "",
    phone: "",
    email: "",
    stage: "",
    source: "",
    address: "",
    state: "" as "" | UsState,
    tags: [] as string[],
  });
  const [consent, setConsent] = useState<ConsentStatus | null>(null);
  const [acked, setAcked] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [lines, setLines] = useState<TranscriptLine[]>([]);
  const [card, setCard] = useState<CoachingCard | null>(null);
  const [demos, setDemos] = useState<DemoScenario[]>([]);
  const [demoId, setDemoId] = useState("nj-price-callback");
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState("");
  const socketRef = useRef<WebSocket | null>(null);
  const sessionRef = useRef<string | null>(null);

  useEffect(() => {
    chrome.storage.local.get(["backendUrl"], (result) => {
      if (result.backendUrl) setBackend(result.backendUrl);
    });
    chrome.runtime.onMessage.addListener((message) => {
      if (message?.type === "fub.contact") {
        setContact({
          contactId: message.contactId ?? "",
          name: message.name ?? "",
          url: message.url ?? "",
          phone: message.phone ?? "",
          email: message.email ?? "",
          stage: message.stage ?? "",
          source: message.source ?? "",
          address: message.address ?? "",
          state: message.state === "PA" || message.state === "NJ" ? message.state : "",
          tags: Array.isArray(message.tags) ? message.tags : [],
        });
        if (message.state === "PA" || message.state === "NJ") setState(message.state);
      }
    });
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const url = tabs[0]?.url ?? "";
      const match = url.match(/\/people\/view\/(\d+)/);
      setContact((prev) => ({ ...prev, url, contactId: match?.[1] ?? prev.contactId }));
    });
  }, []);

  useEffect(() => {
    fetch(`${backend}/api/consent/${state}`, { credentials: "include" })
      .then((r) => r.json())
      .then((data: ConsentStatus) => {
        setConsent(data);
        setAcked(state === "NJ");
      })
      .catch(() => setError("Cannot reach backend. Start the Unify server first."));
    fetch(`${backend}/api/demo-scripts`, { credentials: "include" })
      .then((r) => r.json())
      .then(setDemos)
      .catch(() => undefined);
  }, [backend, state]);

  function connect(): Promise<WebSocket> {
    const wsUrl = backend.replace(/^http/, "ws") + "/ws";
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(wsUrl);
      socketRef.current = socket;
      socket.onopen = () => {
        socket.send(JSON.stringify({ type: "hello", clientType: "chrome-extension" }));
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
        if (msg.type === "consent.status") setAcked(msg.acknowledged);
        if (msg.type === "transcript.line") setLines((prev) => [...prev, msg.line]);
        if (msg.type === "coaching.card") setCard(msg.card);
        if (msg.type === "demo.status") setStatus(msg.status);
        if (msg.type === "error") setError(msg.message);
      };
    });
  }

  async function start(mode: "demo" | "live-mic" | "tab-capture") {
    setError("");
    setLines([]);
    setCard(null);
    chrome.storage.local.set({ backendUrl: backend });
    let socket: WebSocket;
    try {
      socket = await connect();
    } catch {
      setError("Could not reach the coaching server. Check the backend URL and that you are signed in.");
      throw new Error("connect failed");
    }
    socket.send(
      JSON.stringify({
        type: "session.start",
        clientType: "chrome-extension",
        mode,
        state,
        contactName: contact.name,
        contactId: contact.contactId,
        demoId: mode === "demo" ? demoId : undefined,
      }),
    );
  }

  async function waitSession() {
    if (!sessionRef.current) await start("demo");
    const t0 = Date.now();
    while (!sessionRef.current && Date.now() - t0 < 3000) {
      await new Promise((r) => setTimeout(r, 40));
    }
    return sessionRef.current;
  }

  async function acknowledge() {
    const sid = sessionRef.current ?? (await waitSession());
    if (!sid) return;
    socketRef.current?.send(JSON.stringify({ type: "consent.acknowledge", sessionId: sid, state: "PA" }));
    setAcked(true);
  }

  async function playDemo() {
    if (state === "PA" && !acked) {
      setError("Pennsylvania consent is required.");
      return;
    }
    await waitSession();
    socketRef.current?.send(
      JSON.stringify({ type: "demo.control", sessionId: sessionRef.current, action: "play" }),
    );
  }

  function control(action: "pause" | "resume" | "mute" | "unmute" | "stop") {
    if (!sessionRef.current) return;
    socketRef.current?.send(JSON.stringify({ type: "session.control", sessionId: sessionRef.current, action }));
    chrome.runtime.sendMessage({ type: `capture.${action === "unmute" ? "start" : action}` }).catch(() => undefined);
  }

  async function startCapture() {
    if (state === "PA" && !acked) {
      setError("Pennsylvania consent is required before tab or mic capture.");
      return;
    }
    try {
      await start("tab-capture");
    } catch {
      return;
    }
    chrome.runtime.sendMessage({ type: "capture.start", backendUrl: backend }, (result) => {
      if (!result?.ok) setError("Tab audio was not available. Listening on the microphone only.");
    });
    const Ctor = window.SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!Ctor) return;
    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang = "en-US";
    recognition.onresult = (event: any) => {
      const text = event.results[event.results.length - 1][0].transcript;
      if (!sessionRef.current) return;
      socketRef.current?.send(
        JSON.stringify({
          type: "transcript.utterance",
          sessionId: sessionRef.current,
          text,
          speaker: "unknown",
          isFinal: true,
        }),
      );
    };
    recognition.start();
  }

  return (
    <div className="panel">
      <p className="brand">Unify Real Estate Team, brokered by eXp Realty</p>
      <h1>FUB Side Panel Coach</h1>
      <label>
        Backend URL
        <input value={backend} onChange={(e) => setBackend(e.target.value)} />
      </label>
      <p className="meta">
        Default coach: https://unify-call-coach.apps.grok.bot. Lead name, contact id, and call lines go only to this URL.
      </p>
      <p className="meta">
        {contact.name || "No Follow Up Boss lead detected"} {contact.contactId ? `· #${contact.contactId}` : ""}
        <br />
        {contact.phone} {contact.email}
        <br />
        {contact.state || state} · {contact.source || "Source unknown"} · {contact.stage || "Stage unknown"}
        <br />
        {contact.address}
        <br />
        {(contact.tags ?? []).join(" · ")}
        <br />
        {contact.url || "Open a Follow Up Boss person page"}
      </p>
      <button onClick={() => void startCapture()}>Activate Call Coaching</button>
      <label>
        State
        <select value={state} onChange={(e) => setState(e.target.value as UsState)}>
          <option value="NJ">New Jersey</option>
          <option value="PA">Pennsylvania</option>
        </select>
      </label>
      {consent && state === "PA" && (
        <div className="banner danger">
          <strong>{consent.title}</strong>
          <p>{consent.message}</p>
          {!acked && <button onClick={() => void acknowledge()}>Lead consented</button>}
        </div>
      )}
      {consent && state === "NJ" && <div className="banner info">{consent.message}</div>}
      <label>
        Demo
        <select value={demoId} onChange={(e) => setDemoId(e.target.value)}>
          {demos.map((demo) => (
            <option key={demo.id} value={demo.id}>
              {demo.title}
            </option>
          ))}
        </select>
      </label>
      <div className="row">
        <button onClick={() => void playDemo()}>Play Demo</button>
        <button onClick={() => control("pause")}>Pause</button>
        <button onClick={() => control("mute")}>Mute</button>
        <button onClick={() => control("stop")}>Stop</button>
        <button onClick={() => void startCapture()}>Capture tab + mic</button>
      </div>
      <p className="meta">Status: {status}</p>
      {error && <p className="error">{error}</p>}
      <h2>Transcript</h2>
      {lines.map((line) => (
        <p key={line.id}>
          <strong>{line.speaker}:</strong> {line.text}
        </p>
      ))}
      {card && (
        <article className="card">
          <h2>{card.detected}</h2>
          <p>
            {card.frameworkName} · {card.frameworkStep}
          </p>
          <ol>
            {card.responses.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ol>
          <p>{card.followUpQuestion}</p>
          <p>{card.tonalityCue}</p>
          {card.complianceNote && <p>{card.complianceNote}</p>}
          {card.fubPrompt && <p>{card.fubPrompt}</p>}
        </article>
      )}
      <p className="meta">Session {sessionId ?? "not started"}</p>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <SidePanel />
  </React.StrictMode>,
);
