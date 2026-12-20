// AI suggestions with AI_MODE=mock (test database only). Each test uses its own tickets made
// from the demo fixtures with run-unique ids. Failure cases swap the provider through
// configureAIForTests and always restore it.
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { configureAIForTests, AI_LIMITS } from "../src/ai/service.js";
import type { AIProvider, AITicketInput } from "../src/ai/provider.js";
import { prisma } from "../src/db.js";
import { loadInboundFixture } from "../src/demo-data.js";
import { receiveInboundMessage } from "../src/inbound.js";

const ORIGIN = process.env.CLIENT_ORIGIN!;
const run = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let n = 0;
type Agent = ReturnType<typeof request.agent>;
let agent: Agent;
let agentId: string;

async function ticketFrom(fixture: string) {
  const email = { ...(await loadInboundFixture(fixture)), messageId: `ai-${run}-${++n}@helpdesk.test` };
  const { ticketId } = await receiveInboundMessage(prisma, email);
  return prisma.ticket.findUniqueOrThrow({ where: { id: ticketId }, include: { messages: { orderBy: { id: "asc" } } } });
}
const ai = (ticketId: number, action: string, body: object = {}) => agent.post(`/api/tickets/${ticketId}/ai/${action}`).set("Origin", ORIGIN).send(body);


beforeAll(async () => {
  agent = request.agent(app);
  expect((await agent.post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email: process.env.SEED_AGENT_EMAIL, password: process.env.SEED_AGENT_PASSWORD })).status).toBe(200);
  agentId = (await prisma.user.findUniqueOrThrow({ where: { email: process.env.SEED_AGENT_EMAIL! } })).id;
});
afterEach(() => configureAIForTests(null));
afterAll(async () => {
  await agent.post("/api/auth/sign-out").set("Origin", ORIGIN).send({});
  await prisma.$disconnect();
});

describe("mock outputs are fixed and marked as mock", () => {
  it("classify suggests one of the three categories with a reason, and changes nothing", async () => {
    const refund = await ticketFrom("course-refund.json");
    const login = await ticketFrom("course-login.json");
    const question = await ticketFrom("course-question.json");

    const r1 = await ai(refund.id, "classify");
    expect(r1.status).toBe(200);
    expect(r1.body).toEqual({ category: "REFUND_REQUEST", reason: 'הפונה מבקש החזר כספי (נמצאה המילה "החזר").', messageIds: [], provider: "mock", mock: true });
    // Terms are checked in a fixed order: "שגיאה" (in the email) comes before "להיכנס" (subject).
    expect((await ai(login.id, "classify")).body).toMatchObject({
      category: "TECHNICAL_QUESTION",
      reason: 'הפונה מתאר תקלה טכנית (נמצאה המילה "שגיאה").',
      messageIds: [login.messages[0].id],
    });
    expect((await ai(question.id, "classify")).body).toMatchObject({
      category: "GENERAL_QUESTION",
      reason: "לא נמצאו סימנים לבקשת החזר או לתקלה טכנית, לכן זו שאלה כללית.",
      messageIds: [question.messages[0].id],
    });

    for (const t of [refund, login, question]) {
      const after = await prisma.ticket.findUniqueOrThrow({ where: { id: t.id } });
      expect({ category: after.category, version: after.version }).toEqual({ category: t.category, version: t.version });
      expect(await prisma.auditEvent.count({ where: { ticketId: t.id } })).toBe(1); // only TICKET_CREATED
    }
  });

  it("summary gives problem, actions taken and missing info, citing real message ids", async () => {
    const t = await ticketFrom("course-login.json");
    const draft = await agent.post(`/api/tickets/${t.id}/drafts`).set("Origin", ORIGIN).send({ body: "בדקנו את החשבון שלך. נסו שוב עכשיו." });
    await agent.post(`/api/tickets/${t.id}/drafts/${draft.body.draft.id}/approve`).set("Origin", ORIGIN).send({ actionId: randomUUID(), body: draft.body.draft.body });
    const messages = await prisma.message.findMany({ where: { ticketId: t.id }, orderBy: { id: "asc" } });
    const [inbound, outbound] = messages;

    const res = await ai(t.id, "summarize");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      problem: { text: "אני מנסה להיכנס לקורס באתר ומקבל הודעת שגיאה אחרי ההתחברות.", messageIds: [inbound.id] },
      actionsTaken: [{ text: "נשלחה תשובה: בדקנו את החשבון שלך.", messageIds: [outbound.id] }],
      missingInfo: [{ text: "צילום מסך או נוסח מדויק של הודעת השגיאה.", messageIds: [inbound.id] }],
      provider: "mock",
      mock: true,
    });
  });

  it("suggest-reply and polish return fixed text", async () => {
    const t = await ticketFrom("course-login.json");
    const kbLogin = await prisma.knowledgeBaseArticle.findUniqueOrThrow({ where: { key: "KB-LOGIN-01" } });
    expect((await ai(t.id, "suggest-reply")).body).toEqual({
      kind: "ANSWER",
      body: `שלום Demo Student,\n\nתודה על הפנייה. לפי המידע שלנו (KB-LOGIN-01):\n${kbLogin.content}\n\nבברכה,\nצוות התמיכה`,
      sources: [{ key: "KB-LOGIN-01", version: kbLogin.version, title: kbLogin.title, content: kbLogin.content }],
      provider: "mock",
      mock: true,
    });
    const polished = await ai(t.id, "polish", { draft: "  תודה   על הפנייה \n\n\n\n נבדוק  " });
    expect(polished.body).toEqual({ body: "שלום,\n\nתודה על הפנייה\n\nנבדוק\n\nבברכה,\nצוות התמיכה", provider: "mock", mock: true });
    // Already greeted and signed: only whitespace is tidied.
    expect((await ai(t.id, "polish", { draft: "שלום רב,\nבדקנו.\nבברכה, דנה" })).body.body).toBe("שלום רב,\nבדקנו.\nבברכה, דנה");
  });
});

describe("limits and validation", () => {
  it("the provider sees at most 20 messages, each cut to 2,000 characters, within 12,000 in total, newest kept", async () => {
    const t = await ticketFrom("course-login.json");
    await prisma.message.createMany({
      data: Array.from({ length: 24 }, (_, i) => ({ ticketId: t.id, direction: "OUTBOUND" as const, sender: "AGENT" as const, authorId: agentId, body: `#${i} ${"א".repeat(3_000)}` })),
    }); // this test's own ticket
    let seen: AITicketInput | undefined;
    const spy: AIProvider = {
      name: "spy",
      classify: async (input) => ((seen = input), { category: "GENERAL_QUESTION", reason: "spy", messageIds: [] }),
      summarize: async () => ({ problem: { text: "x", messageIds: [] }, actionsTaken: [], missingInfo: [] }),
      suggestReply: async () => ({ body: "x" }),
      polishDraft: async () => ({ body: "x" }),
    };
    configureAIForTests({ provider: spy });
    expect((await ai(t.id, "classify")).body.mock).toBe(false);
    expect(seen!.messages.length).toBeLessThanOrEqual(AI_LIMITS.maxMessages);
    expect(seen!.messages.every((m) => m.body.length <= AI_LIMITS.maxMessageChars + 1)).toBe(true);
    expect(seen!.messages.reduce((sum, m) => sum + m.body.length, 0)).toBeLessThanOrEqual(AI_LIMITS.maxTotalChars);
    expect(seen!.messages.at(-1)!.body.startsWith("#23 ")).toBe(true); // the newest message is kept
  });

  it("rejects a draft that is empty or too long, and unknown fields", async () => {
    const t = await ticketFrom("course-login.json");
    expect((await ai(t.id, "polish", { draft: "  " })).status).toBe(400);
    expect((await ai(t.id, "polish", { draft: "x".repeat(AI_LIMITS.maxDraftChars + 1) })).status).toBe(400);
    expect((await ai(t.id, "classify", { category: "REFUND_REQUEST" })).status).toBe(400);
  });

  const broken = (overrides: Partial<AIProvider>): AIProvider => ({
    name: "broken",
    classify: async () => ({ category: "GENERAL_QUESTION", reason: "ok", messageIds: [] }),
    summarize: async () => ({ problem: { text: "ok", messageIds: [] }, actionsTaken: [], missingInfo: [] }),
    suggestReply: async () => ({ body: "ok" }),
    polishDraft: async () => ({ body: "ok" }),
    ...overrides,
  });

  it.each([
    ["a category outside the three", "classify", { classify: async () => ({ category: "SPAM", reason: "x", messageIds: [] }) }],
    ["an empty reason", "classify", { classify: async () => ({ category: "GENERAL_QUESTION", reason: " ", messageIds: [] }) }],
    ["a cited message id that isn't in the ticket", "classify", { classify: async () => ({ category: "GENERAL_QUESTION", reason: "x", messageIds: [999999999] }) }],
    ["a summary without its lists", "summarize", { summarize: async () => ({ problem: { text: "x", messageIds: [] } }) }],
    ["a summary citing an invented message", "summarize", { summarize: async () => ({ problem: { text: "x", messageIds: [123456789] }, actionsTaken: [], missingInfo: [] }) }],
    ["an empty reply", "suggest-reply", { suggestReply: async () => ({ body: "" }) }],
    ["a reply that is too long", "suggest-reply", { suggestReply: async () => ({ body: "x".repeat(AI_LIMITS.maxOutputChars + 1) }) }],
  ])("invalid output (%s) gives 502 AI_INVALID_OUTPUT", async (_label, action, overrides) => {
    const t = await ticketFrom("course-login.json");
    configureAIForTests({ provider: broken(overrides as Partial<AIProvider>) });
    const res = await ai(t.id, action);
    expect(res.status).toBe(502);
    expect(res.body.code).toBe("AI_INVALID_OUTPUT");
  });
});

describe("an AI failure never blocks manual work", () => {
  it.each([
    ["the provider throws", { provider: { name: "x", classify: async () => { throw new Error("boom"); } } as unknown as AIProvider }, 502, "AI_UNAVAILABLE"],
    ["the provider is too slow", { provider: { name: "x", classify: () => new Promise(() => {}) } as unknown as AIProvider, timeoutMs: 50 }, 504, "AI_TIMEOUT"],
    ["AI is off", { provider: null }, 503, "AI_DISABLED"],
  ])("%s: a clear error, and the ticket can still be handled by hand", async (_label, config, status, code) => {
    const t = await ticketFrom("course-login.json");
    configureAIForTests(config);
    const res = await ai(t.id, "classify");
    expect(res.status).toBe(status);
    expect(res.body.code).toBe(code);

    // Manual work right after: change the category, save and approve a reply.
    const patched = await agent.patch(`/api/tickets/${t.id}`).set("Origin", ORIGIN).send({ version: t.version, category: "TECHNICAL_QUESTION" });
    expect(patched.status).toBe(200);
    const draft = await agent.post(`/api/tickets/${t.id}/drafts`).set("Origin", ORIGIN).send({ body: "תשובה ידנית" });
    expect(draft.status).toBe(201);
    const approved = await agent.post(`/api/tickets/${t.id}/drafts/${draft.body.draft.id}/approve`).set("Origin", ORIGIN).send({ actionId: randomUUID(), body: "תשובה ידנית" });
    expect(approved.status).toBe(201);
  });
});

describe("applying a suggested category needs the agent and is audited", () => {
  it("the agent approves the suggestion: category changes and the audit event says it came from AI", async () => {
    const t = await ticketFrom("course-refund.json");
    expect(t.category).toBe("GENERAL_QUESTION");
    const suggestion = (await ai(t.id, "classify")).body;
    const res = await agent.patch(`/api/tickets/${t.id}`).set("Origin", ORIGIN).send({ version: t.version, category: suggestion.category, categorySource: "AI_SUGGESTION", aiReason: suggestion.reason });
    expect(res.status).toBe(200);
    expect(res.body.ticket).toMatchObject({ category: "REFUND_REQUEST", version: t.version + 1 });
    const event = await prisma.auditEvent.findFirstOrThrow({ where: { ticketId: t.id, action: "CATEGORY_CHANGED" } });
    expect(event).toMatchObject({ actorType: "USER", actorUserId: agentId, details: { from: "GENERAL_QUESTION", to: "REFUND_REQUEST", source: "AI_SUGGESTION", aiReason: suggestion.reason } });
  });

  it("a stale version or a bad source is refused and changes nothing", async () => {
    const t = await ticketFrom("course-refund.json");
    const send = (body: object) => agent.patch(`/api/tickets/${t.id}`).set("Origin", ORIGIN).send(body);
    expect((await send({ version: t.version + 5, category: "REFUND_REQUEST", categorySource: "AI_SUGGESTION" })).status).toBe(409);
    expect((await send({ version: t.version, category: "REFUND_REQUEST", categorySource: "ROBOT" })).status).toBe(400);
    expect((await send({ version: t.version, status: "RESOLVED", categorySource: "AI_SUGGESTION" })).status).toBe(400);
    expect((await send({ version: t.version, category: "REFUND_REQUEST", aiReason: "no source" })).status).toBe(400);
    const after = await prisma.ticket.findUniqueOrThrow({ where: { id: t.id } });
    expect({ category: after.category, status: after.status, version: after.version }).toEqual({ category: t.category, status: t.status, version: t.version });
  });
});

describe("access", () => {
  it("needs a session (401), the client's Origin (403) and an existing ticket (404)", async () => {
    const t = await ticketFrom("course-login.json");
    expect((await request(app).post(`/api/tickets/${t.id}/ai/classify`).set("Origin", ORIGIN).send({})).status).toBe(401);
    expect((await agent.post(`/api/tickets/${t.id}/ai/classify`).set("Origin", "http://evil.example").send({})).status).toBe(403);
    expect((await agent.post(`/api/tickets/${t.id}/ai/classify`).send({})).status).toBe(403);
    expect((await ai(2147483000, "classify")).status).toBe(404);
  });
});
