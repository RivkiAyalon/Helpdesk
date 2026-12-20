// Technical logs vs business audit events (test database only).
// Captures every log line while doing real work full of planted secrets and markers, then checks
// that none of them reach the logs, that the useful fields are there, and that failed AI or send
// actions keep the draft and map to Hebrew messages in the client.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { configureAIForTests } from "../src/ai/service.js";
import { createMockAIProvider } from "../src/ai/provider.js";
import { prisma } from "../src/db.js";
import { loadInboundFixture } from "../src/demo-data.js";
import { receiveInboundMessage } from "../src/inbound.js";
import { captureLogs, sanitize, scrub, type LogEntry } from "../src/log.js";
import { createMockProvider } from "../src/mail/provider.js";
import { drain } from "../src/outbox/worker.js";

const ORIGIN = process.env.CLIENT_ORIGIN!;
const run = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const AGENT_PASSWORD = process.env.SEED_AGENT_PASSWORD!;
const BODY_MARKER = `CUSTOMER-BODY-MARKER-${run}`;
const DRAFT_MARKER = `DRAFT-BODY-MARKER-${run}`;
const SENDER = `private-sender-${run}@example.test`;
const BEARER = `bearer-secret-${run}`;

let cap: ReturnType<typeof captureLogs>;
let agent: ReturnType<typeof request.agent>;
let sessionCookie = "";
let ticketId: number;
let draftId: number;

const post = (p: string, body: object) => agent.post(p).set("Origin", ORIGIN).send(body);
const byEvent = (event: string) => cap.entries.filter((e) => e.event === event);

beforeAll(async () => {
  cap = captureLogs();
  agent = request.agent(app);
  const signIn = await post("/api/auth/sign-in/email", { email: process.env.SEED_AGENT_EMAIL, password: AGENT_PASSWORD });
  expect(signIn.status).toBe(200);
  sessionCookie = ([] as string[]).concat(signIn.headers["set-cookie"] ?? []).find((c) => c.includes("session_token="))!.split(";")[0].split("=")[1];

  // A customer email (address and body must never be logged), a draft, AI calls, an approval, a send.
  const email = { ...(await loadInboundFixture("course-login.json")), messageId: `log-${run}@helpdesk.test`, from: SENDER, body: `${BODY_MARKER}\nאני לא מצליח להיכנס לקורס.` };
  ticketId = (await receiveInboundMessage(prisma, email)).ticketId;
  const draft = await post(`/api/tickets/${ticketId}/drafts`, { body: `${DRAFT_MARKER} שלום, בדקנו.` });
  draftId = draft.body.draft.id;
  await agent.patch(`/api/tickets/${ticketId}/drafts/${draftId}`).set("Origin", ORIGIN).send({ body: `${DRAFT_MARKER} שלום, בדקנו ונחזור תוך 2 ימים.`, version: 1 });
  await agent.get(`/api/tickets/${ticketId}/drafts/${draftId}/preview`).set("Authorization", `Bearer ${BEARER}`);
  for (const action of ["classify", "summarize", "suggest-reply"]) await post(`/api/tickets/${ticketId}/ai/${action}`, {});
  await post(`/api/tickets/${ticketId}/ai/polish`, { draft: `${DRAFT_MARKER} נחזור תוך 2 ימים.` });
  // A failing AI whose error message contains a password, a body and a token: must be scrubbed.
  configureAIForTests({ provider: { ...createMockAIProvider(), classify: async () => { throw new Error(`boom ${AGENT_PASSWORD} ${BODY_MARKER} session_token=${sessionCookie}`); } } });
  await post(`/api/tickets/${ticketId}/ai/classify`, {});
  configureAIForTests(null);
  const current = (await agent.get(`/api/tickets/${ticketId}/drafts`)).body.drafts[0];
  await post(`/api/tickets/${ticketId}/drafts/${draftId}/approve`, { actionId: randomUUID(), body: current.body });
  await drain(prisma, createMockProvider(), { workerId: `log-test-${run}`, scope: { ticketIds: [ticketId] } });
  // Odd requests: a bad cookie header, malformed JSON.
  await request(app).get("/api/tickets").set("Cookie", `better-auth.session_token=${sessionCookie}x; other=${BEARER}`);
  await agent.patch(`/api/tickets/${ticketId}`).set("Origin", ORIGIN).set("Content-Type", "application/json").send(`{"note":"${BODY_MARKER}`);
});

afterAll(async () => {
  configureAIForTests(null);
  cap.stop();
  await agent.post("/api/auth/sign-out").set("Origin", ORIGIN).send({});
  await prisma.$disconnect();
});

describe("logs never contain secrets, cookies or message bodies", () => {
  it("none of the planted values appear in any log line", () => {
    const text = cap.text();
    expect(cap.entries.length).toBeGreaterThan(20);
    const forbidden: [string, string | undefined][] = [
      ["agent password", AGENT_PASSWORD],
      ["admin password", process.env.ADMIN_PASSWORD],
      ["auth secret", process.env.BETTER_AUTH_SECRET],
      ["database URL", process.env.DATABASE_URL],
      ["session cookie value", sessionCookie],
      ["bearer token", BEARER],
      ["customer message body", BODY_MARKER],
      ["draft / reply body", DRAFT_MARKER],
      ["customer email address", SENDER],
    ];
    for (const [label, value] of forbidden) {
      expect(value, label).toBeTruthy();
      expect(text.includes(value!), `${label} leaked into the logs`).toBe(false);
    }
    expect(text).not.toMatch(/"(password|cookie|authorization|body|content|draft)":"(?!\[REDACTED\])/i);
  });

  it("the logger redacts sensitive keys and scrubs secret values wherever they appear", () => {
    const out = sanitize({ password: "x", nested: { sessionToken: "y", cookie: "z", Authorization: "Bearer q" }, body: "hello", draftId: 7, note: `uses ${process.env.BETTER_AUTH_SECRET}` }) as Record<string, unknown>;
    expect(out).toMatchObject({ password: "[REDACTED]", nested: { sessionToken: "[REDACTED]", cookie: "[REDACTED]", Authorization: "[REDACTED]" }, body: "[REDACTED]", draftId: 7 });
    expect(out.note).toBe("uses [REDACTED]");
    expect(scrub(`token session_token=abc.def; x`)).toBe("token session_token=[REDACTED]; x");
    expect(scrub("y".repeat(1000)).length).toBeLessThanOrEqual(301);
  });

  it("an AI provider's error is logged without its message (it may echo customer text), only name and code locations", () => {
    const err = byEvent("ai_provider_error").at(-1)!;
    expect(err.errorName).toBe("Error");
    expect(err.errorMessage).toBeUndefined();
    expect(String(err.stack)).toMatch(/^\s*at /);
    expect(JSON.stringify(err)).not.toContain("boom");
  });

  it("error messages are scrubbed of secret values and session tokens when they are logged", async () => {
    const { errorFields } = await import("../src/log.js");
    const fields = errorFields(new Error(`db failed for ${process.env.DATABASE_URL} with session_token=abc123`));
    expect(fields.errorMessage).toBe("db failed for [REDACTED] with session_token=[REDACTED]");
    const prismaLike = Object.assign(new Error(`Invalid create: { body: "${BODY_MARKER}" }`), { name: "PrismaClientValidationError" });
    expect(errorFields(prismaLike).errorMessage).toBeUndefined();
  });
});

describe("logs carry request id, ticket id, action, duration and result", () => {
  const isNum = (v: unknown) => typeof v === "number" && v >= 0;

  it("every request is logged with an id, a normalised route (no query, no ids), status, duration and result", () => {
    const reqs = byEvent("http_request");
    expect(reqs.length).toBeGreaterThan(10);
    for (const r of reqs) {
      expect(r.requestId).toMatch(/^[A-Za-z0-9._-]{8,100}$/);
      expect(isNum(r.durationMs)).toBe(true);
      expect(["ok", "rejected", "error"]).toContain(r.result);
      expect(String(r.action)).not.toMatch(/\?|\/\d+(\/|$)/);
    }
    const approve = reqs.find((r) => r.action === "POST /api/tickets/:id/drafts/:id/approve")!;
    expect(approve).toMatchObject({ ticketId, status: 201, result: "ok" });
    expect(reqs.some((r) => r.status === 400 && r.ticketId === ticketId)).toBe(true); // the malformed JSON
  });

  it("actions are logged with their own result codes", () => {
    const has = (event: string, fields: Partial<LogEntry>) => expect(byEvent(event).some((e) => Object.entries(fields).every(([k, v]) => e[k] === v)), `${event} ${JSON.stringify(fields)}`).toBe(true);
    has("inbound_receive", { ticketId, result: "CREATED", provider: "fixture" });
    has("draft_action", { ticketId, draftId, action: "draft_create", result: "ok" });
    has("draft_action", { ticketId, draftId, action: "draft_approve", result: "created" });
    has("ai_action", { ticketId, action: "ai_classify", result: "ok" });
    has("ai_action", { ticketId, action: "ai_suggest_reply", result: "ok" });
    has("ai_action", { ticketId, action: "ai_classify", result: "AI_UNAVAILABLE" });
    has("outbox_send", { ticketId, service: "worker", result: "sent", provider: "mock" });
    for (const e of [...byEvent("ai_action"), ...byEvent("draft_action"), ...byEvent("outbox_send")]) expect(isNum(e.durationMs)).toBe(true);
    expect(byEvent("ai_action").every((e) => typeof e.requestId === "string")).toBe(true);
  });

  it("a client's X-Request-Id is kept when valid and replaced when not", async () => {
    const ok = await request(app).get("/api/health").set("X-Request-Id", `trace-${run}`);
    expect(ok.headers["x-request-id"]).toBe(`trace-${run}`);
    expect(byEvent("http_request").some((e) => e.requestId === `trace-${run}`)).toBe(true);
    const bad = await request(app).get("/api/health").set("X-Request-Id", "bad id with spaces <script>");
    expect(bad.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("business audit events stay separate from technical logs", () => {
  it("audit events record the business changes; AI calls and requests write none", async () => {
    const actions = (await prisma.auditEvent.findMany({ where: { ticketId }, orderBy: { id: "asc" } })).map((a) => a.action);
    expect(actions).toEqual(["TICKET_CREATED", "REPLY_APPROVED", "REPLY_SENT"]);
    expect(actions.some((a) => /request|ai_|log/i.test(a))).toBe(false);
  });
});

describe("a failed AI or send action keeps the draft and maps to a Hebrew message", () => {
  async function freshDraft() {
    const email = { ...(await loadInboundFixture("course-login.json")), messageId: `log-keep-${run}-${randomUUID()}@helpdesk.test` };
    const id = (await receiveInboundMessage(prisma, email)).ticketId;
    const d = (await post(`/api/tickets/${id}/drafts`, { body: "טיוטה שחייבת להישמר" })).body.draft;
    return { ticketId: id, draftId: d.id as number, body: d.body as string };
  }
  const draftOf = (id: number) => prisma.draft.findUniqueOrThrow({ where: { id }, select: { status: true, body: true, version: true } });

  it("AI failures (error, timeout, invalid output) leave the saved draft exactly as it was", async () => {
    const t = await freshDraft();
    const before = await draftOf(t.draftId);
    for (const provider of [
      { ...createMockAIProvider(), polishDraft: async () => { throw new Error("down"); } },
      { ...createMockAIProvider(), polishDraft: () => new Promise<never>(() => {}) },
      { ...createMockAIProvider(), polishDraft: async () => ({ body: "" }) },
    ]) {
      configureAIForTests({ provider, timeoutMs: 50 });
      const res = await post(`/api/tickets/${t.ticketId}/ai/polish`, { draft: t.body });
      expect([502, 504]).toContain(res.status);
      expect(await draftOf(t.draftId)).toEqual(before);
    }
    configureAIForTests(null);
  });

  it("a refused approval leaves the draft unapproved with its text", async () => {
    const t = await freshDraft();
    const res = await post(`/api/tickets/${t.ticketId}/drafts/${t.draftId}/approve`, { actionId: randomUUID(), body: "טקסט אחר מהטיוטה" });
    expect(res.body.code).toBe("DRAFT_CHANGED");
    expect(await draftOf(t.draftId)).toMatchObject({ status: "DRAFT", body: t.body });
  });

  it("a failed send keeps the reply text on the message and shows the failure status", async () => {
    const fixture = await loadInboundFixture("course-login.json");
    const id = (await receiveInboundMessage(prisma, { ...fixture, from: `mock-fail-${run}@example.test`, messageId: `log-fail-${run}@helpdesk.test` })).ticketId;
    const d = (await post(`/api/tickets/${id}/drafts`, { body: "תשובה שהשליחה שלה תיכשל" })).body.draft;
    await post(`/api/tickets/${id}/drafts/${d.id}/approve`, { actionId: randomUUID(), body: d.body });
    await drain(prisma, createMockProvider(), { workerId: `log-fail-${run}`, scope: { ticketIds: [id] } });
    const detail = (await agent.get(`/api/tickets/${id}`)).body.ticket;
    const outbound = detail.messages.find((m: { direction: string }) => m.direction === "OUTBOUND");
    expect(outbound).toMatchObject({ body: "תשובה שהשליחה שלה תיכשל", outboxItem: { status: "FAILED" } });
    expect(byEvent("outbox_send").some((e) => e.ticketId === id && e.result === "failed")).toBe(true);
  });

  it("every error code the AI and draft routes return has a Hebrew message in the client", () => {
    const client = (f: string) => readFileSync(path.resolve(import.meta.dirname, "../../client/src", f), "utf8");
    const hebrewFor = (src: string, code: string) => new RegExp(`case '${code}':[\\s\\S]{0,80}?return [\`'][^\`']*[\\u0590-\\u05FF]`).test(src);
    const aiSrc = client("lib/ai.ts");
    for (const code of ["AI_DISABLED", "AI_TIMEOUT", "AI_UNAVAILABLE", "AI_INVALID_OUTPUT", "AI_MISSING_SOURCE", "AI_CHANGED_FACTS"]) expect(hebrewFor(aiSrc, code), code).toBe(true);
    const composer = client("components/ReplyComposer.tsx");
    for (const code of ["STALE_VERSION", "DRAFT_CHANGED", "ALREADY_APPROVED", "TICKET_CLOSED", "ACTION_ID_REUSED", "INVALID_INPUT", "NOT_FOUND"]) expect(hebrewFor(composer, code), code).toBe(true);
    const tickets = client("lib/tickets.ts");
    for (const status of ["FAILED", "UNKNOWN", "PENDING", "SENT"]) expect(new RegExp(`${status}: \\{ label: '[\\u0590-\\u05FF]`).test(tickets), status).toBe(true);
  });
});
