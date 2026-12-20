// The Express app, without listening. index.ts starts it; integration tests use it directly.
import "./env.js";
import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler } from "express";
import { toNodeHandler } from "better-auth/node";
import { auth } from "./auth.js";
import { prisma } from "./db.js";
import { errorFields, log, msSince, routeOf } from "./log.js";
import { requireAuth, requireTrustedOrigin } from "./middleware/auth.js";
import { aiRouter } from "./routes/ai.js";
import { draftsRouter } from "./routes/drafts.js";
import { outboxRouter } from "./routes/outbox.js";
import { ticketsRouter } from "./routes/tickets.js";
import { usersRouter } from "./routes/users.js";

export const app = express();
app.disable("x-powered-by");

// Request log (technical): one line per request with a request id, route, ticket id, status,
// duration and result. Never headers, cookies, query strings or bodies. Runs first, so it also
// covers Better Auth and rejected requests. Clients may send X-Request-Id to correlate.
app.use((req, res, next) => {
  const incoming = req.get("x-request-id");
  const requestId = incoming && /^[A-Za-z0-9._-]{8,100}$/.test(incoming) ? incoming : randomUUID();
  req.requestId = requestId;
  res.setHeader("X-Request-Id", requestId);
  const start = process.hrtime.bigint();
  res.on("finish", () => {
    const path = req.originalUrl.split("?")[0];
    const ticketId = /^\/api\/tickets\/(\d+)/.exec(path)?.[1];
    const status = res.statusCode;
    log[status >= 500 ? "error" : status >= 400 ? "warn" : "info"]("http_request", {
      requestId,
      action: `${req.method} ${routeOf(path)}`,
      ticketId: ticketId ? Number(ticketId) : undefined,
      userId: req.user?.id,
      status,
      durationMs: msSince(start),
      result: status < 400 ? "ok" : status < 500 ? "rejected" : "error",
    });
  });
  next();
});

// Every state-changing /api request must come from the client's origin, including Better
// Auth's own routes (sign-in, sign-out, update-user, revoke-sessions, ...): Better Auth
// alone accepted those with a foreign or missing Origin. See docs/permissions-audit.md.
app.use("/api", requireTrustedOrigin);

// Better Auth must be mounted before express.json(), which would consume the body.
app.all("/api/auth/*splat", toNodeHandler(auth));

app.use(express.json());

app.get("/api/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});

app.use("/api/users", usersRouter); // admins only
app.use("/api/outbox", outboxRouter); // admins only: failed / unknown sends and recovery
app.use("/api/tickets/:ticketId/drafts", draftsRouter); // draft replies and approval
app.use("/api/tickets/:ticketId/ai", aiRouter); // AI suggestions (never change data)
app.use("/api/tickets", ticketsRouter);

app.get("/api/health", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ok", database: "connected" });
  } catch (error) {
    log.error("health_check_failed", { requestId: _req.requestId, ...errorFields(error) });
    res.status(503).json({ status: "error", database: "unreachable" });
  }
});

// Unknown API paths: JSON, like every other API response.
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found." });
});

// Errors: never send stack traces or internal messages to the client (Express's default
// handler sends an HTML page with the stack outside production). Log them instead.
const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  const type = (error as { type?: string }).type;
  if (type === "entity.parse.failed") {
    res.status(400).json({ error: "The request body is not valid JSON." });
    return;
  }
  if (type === "entity.too.large") {
    res.status(413).json({ error: "The request body is too large." });
    return;
  }
  log.error("unhandled_error", { requestId: _req.requestId, action: `${_req.method} ${routeOf(_req.originalUrl)}`, ...errorFields(error) });
  res.status(500).json({ error: "Internal server error." });
};
app.use(errorHandler);
