import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express from "express";
import { WebSocketServer } from "ws";
import { WS_PATH, isClientType } from "@unify/shared";
import { getConsentStatus } from "./consent.js";
import { DEMO_SCENARIOS } from "./demoScripts.js";
import { lookupFubPerson } from "./optionalAi.js";
import { PlaybookStore } from "./playbookStore.js";
import { SessionHub } from "./sessionHub.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);

export async function createApp(store = new PlaybookStore()) {
  await store.load();
  const app = express();
  const hub = new SessionHub(store);

  app.use(cors());
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      service: "unify-live-call-coach",
      optionalKeys: {
        fub: Boolean(process.env.FUB_API_KEY),
        deepgram: Boolean(process.env.DEEPGRAM_API_KEY),
        openai: Boolean(process.env.OPENAI_API_KEY),
        anthropic: Boolean(process.env.ANTHROPIC_API_KEY),
      },
    });
  });

  app.get("/api/consent/:state", (req, res) => {
    const state = req.params.state === "PA" ? "PA" : req.params.state === "NJ" ? "NJ" : null;
    if (!state) {
      res.status(400).json({ error: "state must be NJ or PA" });
      return;
    }
    res.json(getConsentStatus(state));
  });

  app.get("/api/demo-scripts", (_req, res) => {
    res.json(DEMO_SCENARIOS);
  });

  app.get("/api/playbooks", (_req, res) => {
    res.json(store.list());
  });

  app.get("/api/playbooks/:id", (req, res) => {
    const playbook = store.get(req.params.id);
    if (!playbook) {
      res.status(404).json({ error: "Playbook not found" });
      return;
    }
    res.json(playbook);
  });

  app.post("/api/playbooks", async (req, res) => {
    if (!req.body?.name || !req.body?.kind) {
      res.status(400).json({ error: "name and kind are required" });
      return;
    }
    const created = await store.create(req.body);
    res.status(201).json(created);
  });

  app.put("/api/playbooks/:id", async (req, res) => {
    const updated = await store.update(req.params.id, req.body ?? {});
    if (!updated) {
      res.status(404).json({ error: "Playbook not found" });
      return;
    }
    res.json(updated);
  });

  app.delete("/api/playbooks/:id", async (req, res) => {
    const ok = await store.remove(req.params.id);
    if (!ok) {
      res.status(404).json({ error: "Playbook not found" });
      return;
    }
    res.status(204).end();
  });

  app.get("/api/fub/people/:id", async (req, res) => {
    if (!process.env.FUB_API_KEY) {
      res.json({
        available: false,
        reason: "FUB_API_KEY is not set. Contact lookup stays local to the dashboard.",
      });
      return;
    }
    const person = await lookupFubPerson(req.params.id);
    res.json({ available: true, person });
  });

  const webDist = path.resolve(here, "../../web/dist");
  app.use(express.static(webDist));
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api") || req.path.startsWith("/health") || req.path.startsWith("/ws")) {
      next();
      return;
    }
    res.sendFile(path.join(webDist, "index.html"), (err) => {
      if (err) next();
    });
  });

  const server = createServer(app);
  const wss = new WebSocketServer({ server, path: WS_PATH });

  wss.on("connection", (socket) => {
    let sessionId: string | undefined;
    const send = (message: unknown) => {
      if (socket.readyState === socket.OPEN) {
        socket.send(JSON.stringify(message));
      }
    };

    socket.on("message", (data) => {
      try {
        const parsed = JSON.parse(String(data)) as { clientType?: unknown };
        if (parsed && "clientType" in parsed && parsed.clientType && !isClientType(parsed.clientType)) {
          send({ type: "error", message: "Unsupported clientType", code: "bad_client" });
          return;
        }
        sessionId = hub.handle(parsed, send, sessionId);
      } catch {
        send({ type: "error", message: "Malformed JSON" });
      }
    });

    socket.on("close", () => hub.disconnect(sessionId));
  });

  return { app, server, store, hub };
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const { server } = await createApp();
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Unify Live Call Coach listening on http://127.0.0.1:${PORT}`);
  });
}
