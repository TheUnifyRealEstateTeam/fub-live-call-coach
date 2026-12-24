import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express from "express";
import { WebSocketServer } from "ws";
import { WS_PATH, isClientType, type ClientMessage } from "@unify/shared";
import { getConsentStatus } from "./consent.js";
import { DEMO_SCENARIOS } from "./demoScripts.js";
import { HttpCoach } from "./httpCoach.js";
import { PlaybookStore } from "./playbookStore.js";
import { SessionHub } from "./sessionHub.js";
import { corsOriginAllowed } from "./access.js";
import { requireViewer } from "./requireViewer.js";
import { parsePlaybookInput } from "./validate.js";
import { zipDirectory } from "./zipDir.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);

export async function createApp(store = new PlaybookStore()) {
  await store.load();
  const app = express();
  const hub = new SessionHub(store);
  const httpCoach = new HttpCoach(hub);

  app.use(
    cors({
      origin(origin, callback) {
        callback(null, corsOriginAllowed(origin, undefined));
      },
    }),
  );
  app.use(express.json({ limit: "32kb" }));
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (typeof origin === "string" && !corsOriginAllowed(origin, req.headers.host)) {
      res.status(403).json({ error: "Origin not allowed" });
      return;
    }
    next();
  });

  const hits = new Map<string, { count: number; resetAt: number }>();
  app.use((req, res, next) => {
    if (!req.path.startsWith("/api/coach") && !req.path.startsWith("/api/playbooks")) {
      next();
      return;
    }
    const key = `${req.ip ?? "unknown"}:${req.path.startsWith("/api/playbooks") ? "playbooks" : "coach"}`;
    const now = Date.now();
    const current = hits.get(key);
    if (!current || current.resetAt < now) {
      hits.set(key, { count: 1, resetAt: now + 60_000 });
      next();
      return;
    }
    current.count += 1;
    const limit = req.path.startsWith("/api/playbooks") && req.method !== "GET" ? 30 : 120;
    if (current.count > limit) {
      res.status(429).json({ error: "Too many requests" });
      return;
    }
    next();
  });

  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      service: "unify-live-call-coach",
      optionalKeys: {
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

  app.post("/api/playbooks", requireViewer, async (req, res) => {
    const parsed = parsePlaybookInput(req.body, false);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    try {
      const created = await store.create(parsed.value);
      res.status(201).json(created);
    } catch (error) {
      if (error instanceof Error && error.message === "duplicate_playbook_id") {
        res.status(409).json({ error: "A playbook with that id already exists" });
        return;
      }
      if (error instanceof Error && error.message === "playbook_limit") {
        res.status(409).json({ error: "Playbook limit reached" });
        return;
      }
      res.status(500).json({ error: "Could not save playbook" });
    }
  });

  app.put("/api/playbooks/:id", requireViewer, async (req, res) => {
    const parsed = parsePlaybookInput(req.body ?? {}, true);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    try {
      const updated = await store.update(req.params.id, parsed.value);
      if (!updated) {
        res.status(404).json({ error: "Playbook not found" });
        return;
      }
      res.json(updated);
    } catch {
      res.status(500).json({ error: "Could not save playbook" });
    }
  });

  app.delete("/api/playbooks/:id", requireViewer, async (req, res) => {
    try {
      const ok = await store.remove(req.params.id);
      if (!ok) {
        res.status(404).json({ error: "Playbook not found" });
        return;
      }
      res.status(204).end();
    } catch {
      res.status(500).json({ error: "Could not delete playbook" });
    }
  });

  app.get("/api/fub/people/:id", (_req, res) => {
    res.status(404).json({
      available: false,
      reason: "Follow Up Boss contact lookup is not used. The side panel reads the open contact page.",
    });
  });

  app.post("/api/coach/start", (req, res) => {
    try {
      const body = req.body as ClientMessage;
      if (!body || body.type !== "session.start") {
        res.status(400).json({ error: "session.start is required" });
        return;
      }
      res.json(httpCoach.start(body));
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Could not start coaching" });
    }
  });

  app.post("/api/coach/:sessionId/message", (req, res) => {
    try {
      const events = httpCoach.dispatch(req.params.sessionId, req.body as ClientMessage);
      res.json({ events });
    } catch (error) {
      res.status(404).json({ error: error instanceof Error ? error.message : "Unknown coaching session" });
    }
  });

  app.get("/api/coach/:sessionId/events", (req, res) => {
    const after = Number(req.query.after ?? 0);
    if (req.headers.accept?.includes("text/event-stream")) {
      httpCoach.attach(req.params.sessionId, res);
      return;
    }
    res.json({ events: httpCoach.eventsSince(req.params.sessionId, Number.isFinite(after) ? after : 0) });
  });

  app.get("/api/extension/download", (_req, res) => {
    const dist = [
      path.resolve(here, "../../extension/dist"),
      path.resolve(process.cwd(), "apps/extension/dist"),
    ].find((candidate) => existsSync(path.join(candidate, "manifest.json")));
    if (!dist) {
      res.status(404).json({ error: "Extension build is not available yet." });
      return;
    }
    const zip = zipDirectory(dist);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", 'attachment; filename="unify-fub-call-coach-extension.zip"');
    res.send(zip);
  });

  const webDist = path.resolve(here, "../../web/dist");
  const publicDist = path.resolve(here, "../../../public");
  app.use(express.static(webDist));
  app.use(express.static(publicDist));
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api") || req.path.startsWith("/health") || req.path.startsWith("/ws")) {
      next();
      return;
    }
    const indexFile = existsSync(path.join(webDist, "index.html"))
      ? path.join(webDist, "index.html")
      : path.join(publicDist, "index.html");
    if (req.path === "/fub-panel" || req.path.startsWith("/fub-panel/")) {
      res.setHeader(
        "Content-Security-Policy",
        "script-src 'self' https://eia.followupboss.com; frame-ancestors 'self' https://*.followupboss.com https://app.followupboss.com",
      );
      res.removeHeader("X-Frame-Options");
      try {
        const html = readFileSync(indexFile, "utf8").replace(
          "</body>",
          '    <script type="text/javascript" src="https://eia.followupboss.com/embeddedApps-v1.0.0.js"></script>\n  </body>',
        );
        res.type("html").send(html);
      } catch (err) {
        next(err);
      }
      return;
    }
    res.sendFile(indexFile, (err) => {
      if (err) next();
    });
  });

  const server = createServer(app);
  const wss = new WebSocketServer({ server, path: WS_PATH, maxPayload: 16 * 1024 });

  wss.on("connection", (socket, req) => {
    const origin = req.headers.origin;
    if (typeof origin === "string" && !corsOriginAllowed(origin, req.headers.host)) {
      socket.close();
      return;
    }
    let sessionId: string | undefined;
    const send = (message: unknown) => {
      if (socket.readyState === socket.OPEN) {
        socket.send(JSON.stringify(message));
      }
    };

    socket.on("message", (data) => {
      try {
        const raw = String(data);
        if (raw.length > 16 * 1024) {
          send({ type: "error", message: "Message too large" });
          return;
        }
        const parsed = JSON.parse(raw) as { clientType?: unknown };
        if (!parsed || typeof parsed !== "object") {
          send({ type: "error", message: "Invalid message" });
          return;
        }
        if ("clientType" in parsed && parsed.clientType && !isClientType(parsed.clientType)) {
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
