import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express from "express";
import { WebSocketServer } from "ws";
import { WS_PATH, decodeFubQueryValue, isClientType, type ClientMessage } from "@unify/shared";
import { getConsentStatus } from "./consent.js";
import { ensureSchema } from "./db.js";
import { DEMO_SCENARIOS } from "./demoScripts.js";
import { readFubEmbedAuth, verifyFubSignature, fubEmbeddedSecret } from "./fubSignature.js";
import { HttpCoach } from "./httpCoach.js";
import { deepgramConfigured, languageModelConfigured, transcribeWithDeepgram } from "./optionalAi.js";
import { PlaybookStore } from "./playbookStore.js";
import { takeRateLimit } from "./rateLimit.js";
import { canUsePaidAi, isTeamAdmin, requireViewer } from "./requireViewer.js";
import { SessionHub } from "./sessionHub.js";
import { corsOriginAllowed } from "./access.js";
import {
  clearSessionCookie,
  isAdminSession,
  issueSessionToken,
  passwordsMatch,
  setSessionCookie,
} from "./sessionAuth.js";
import { parsePlaybookInput } from "./validate.js";
import { zipDirectory } from "./zipDir.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);

export async function createApp(store = new PlaybookStore()) {
  await ensureSchema();
  await store.load();
  const app = express();
  const hub = new SessionHub(store);
  const httpCoach = new HttpCoach(hub);

  app.set("trust proxy", 1);
  app.use(
    cors({
      origin(origin, callback) {
        callback(null, corsOriginAllowed(origin, undefined));
      },
      credentials: true,
    }),
  );

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (typeof origin === "string" && !corsOriginAllowed(origin, req.headers.host)) {
      res.status(403).json({ error: "Origin not allowed" });
      return;
    }
    next();
  });

  app.use((req, res, next) => {
    if (!req.path.startsWith("/api/coach") && !req.path.startsWith("/api/playbooks") && !req.path.startsWith("/api/admin")) {
      next();
      return;
    }
    const bucket = req.path.startsWith("/api/playbooks") || req.path.startsWith("/api/admin") ? "playbooks" : "coach";
    const key = `${req.ip ?? "unknown"}:${bucket}`;
    const limit = bucket === "playbooks" && req.method !== "GET" ? 30 : 120;
    void takeRateLimit(key, limit)
      .then((allowed) => {
        if (!allowed) {
          res.status(429).json({ error: "Too many requests" });
          return;
        }
        next();
      })
      .catch(() => {
        res.status(500).json({ error: "Could not check request limits" });
      });
  });

  app.post(
    "/api/coach/transcribe",
    express.raw({ type: ["audio/*", "application/octet-stream"], limit: "2mb" }),
    async (req, res) => {
      if (!(await canUsePaidAi(req))) {
        res.status(401).json({ error: "A verified Follow Up Boss session or team admin sign-in is required." });
        return;
      }
      if (!deepgramConfigured()) {
        res.status(503).json({ error: "Speech transcription is not configured." });
        return;
      }
      const audio = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const result = await transcribeWithDeepgram(audio, String(req.headers["content-type"] ?? "audio/wav"));
      if (!result.ok) {
        res.status(502).json({ error: "Could not transcribe that audio." });
        return;
      }
      res.json({ text: result.text });
    },
  );

  app.use(express.json({ limit: "32kb" }));

  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      service: "unify-live-call-coach",
    });
  });

  app.get("/api/coach/status", async (req, res) => {
    const paidAi = await canUsePaidAi(req);
    const aiRefinement = languageModelConfigured() && paidAi;
    const transcription = deepgramConfigured() && paidAi;
    res.json({
      aiRefinement,
      transcription,
      verified: paidAi,
      mode: aiRefinement ? "ai-refinement" : transcription ? "transcription" : "saved-scripts",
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

  app.post("/api/fub/session", (req, res) => {
    const rawContext = typeof req.body?.context === "string" ? req.body.context : "";
    const rawSignature = typeof req.body?.signature === "string" ? req.body.signature : "";
    const context = decodeFubQueryValue(rawContext);
    const signature = decodeFubQueryValue(rawSignature);
    const secret = fubEmbeddedSecret();
    if (!secret) {
      res.json({ verified: false, reason: "Embedded app secret is not configured." });
      return;
    }
    if (!verifyFubSignature(rawContext, rawSignature, secret) && !verifyFubSignature(context, signature, secret)) {
      console.warn("FUB signature verification failed", {
        contextLen: rawContext.length,
        sigLen: rawSignature.length,
        secretLen: secret.length,
        hasSpace: rawContext.includes(" ") || rawSignature.includes(" "),
        hasPlus: rawContext.includes("+") || rawSignature.includes("+"),
      });
      res.status(401).json({ error: "Follow Up Boss signature is invalid." });
      return;
    }
    const token = issueSessionToken("fub");
    setSessionCookie(req, res, token, "fub");
    res.json({ verified: true, token });
  });

  app.get("/api/admin/session", async (req, res) => {
    res.json({
      admin: await isTeamAdmin(req),
      passwordConfigured: Boolean(process.env.TEAM_ADMIN_PASSWORD?.trim()),
      passwordSession: isAdminSession(req),
    });
  });

  app.post("/api/admin/login", (req, res) => {
    const expected = process.env.TEAM_ADMIN_PASSWORD?.trim() ?? "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!expected) {
      res.status(503).json({ error: "Team admin sign-in is not configured." });
      return;
    }
    if (!password || !passwordsMatch(password, expected)) {
      res.status(401).json({ error: "That team password did not match." });
      return;
    }
    const token = issueSessionToken("admin");
    setSessionCookie(req, res, token, "admin");
    res.json({ ok: true, token });
  });

  app.post("/api/admin/logout", (req, res) => {
    clearSessionCookie(req, res);
    res.json({ ok: true });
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

  app.post("/api/coach/start", async (req, res) => {
    try {
      const body = req.body as ClientMessage;
      if (!body || body.type !== "session.start") {
        res.status(400).json({ error: "session.start is required" });
        return;
      }
      res.json(await httpCoach.start(body, { allowPaidAi: await canUsePaidAi(req) }));
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Could not start coaching" });
    }
  });

  app.post("/api/coach/:sessionId/message", async (req, res) => {
    try {
      const events = await httpCoach.dispatch(req.params.sessionId, req.body as ClientMessage, {
        allowPaidAi: await canUsePaidAi(req),
      });
      res.json({ events });
    } catch (error) {
      res.status(404).json({ error: error instanceof Error ? error.message : "Unknown coaching session" });
    }
  });

  app.get("/api/coach/:sessionId/events", async (req, res) => {
    const after = Number(req.query.after ?? 0);
    const options = { allowPaidAi: await canUsePaidAi(req) };
    if (req.headers.accept?.includes("text/event-stream")) {
      await httpCoach.attach(req.params.sessionId, res, options);
      return;
    }
    const events = await httpCoach.eventsSince(req.params.sessionId, Number.isFinite(after) ? after : 0, options);
    if (!(await hub.eventsFor(req.params.sessionId))) {
      res.status(404).json({ error: "Unknown coaching session" });
      return;
    }
    res.json({ events });
  });

  app.get("/api/extension/download", (_req, res) => {
    const zipCandidates = [
      path.resolve(here, "../../../public/unify-call-coach-extension.zip"),
      path.resolve(process.cwd(), "public/unify-call-coach-extension.zip"),
    ];
    const zipFile = zipCandidates.find((candidate) => existsSync(candidate));
    if (zipFile) {
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", 'attachment; filename="unify-call-coach-extension.zip"');
      res.sendFile(zipFile);
      return;
    }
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
    res.setHeader("Content-Disposition", 'attachment; filename="unify-call-coach-extension.zip"');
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
      const { context, signature } = readFubEmbedAuth(req);
      const secret = fubEmbeddedSecret();
      if (secret && verifyFubSignature(context, signature, secret)) {
        setSessionCookie(req, res, issueSessionToken("fub"), "fub");
      }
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
    let queue = Promise.resolve();
    const send = (message: unknown) => {
      if (socket.readyState === socket.OPEN) {
        socket.send(JSON.stringify(message));
      }
    };

    socket.on("message", (data) => {
      queue = queue.then(async () => {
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
          sessionId = await hub.handle(parsed, send, sessionId, {
            demoTimers: true,
            allowPaidAi: await canUsePaidAi(req),
          });
        } catch {
          send({ type: "error", message: "Malformed JSON" });
        }
      });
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
