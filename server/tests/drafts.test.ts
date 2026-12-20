// Draft replies and the outbox (test database only). Each test uses its own ticket, created
// from a fixture with a run-unique message id; demo tickets are never touched. Tickets,
// messages and outbox items can't be deleted, so what these tests create stays in
// helpdesk_test (ids never collide). Sessions are signed out at the end.
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db.js";
import { loadInboundFixture } from "../src/demo-data.js";
import { receiveInboundMessage } from "../src/inbound.js";

const ORIGIN = process.env.CLIENT_ORIGIN!;
const run = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let n = 0;
type Agent = ReturnType<typeof request.agent>;
let agent: Agent;
let admin: Agent;
let agentId: string;

async function signIn(email: string, password: string) {
  const a = request.agent(app);
  expect((await a.post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email, password })).status).toBe(200);
  return a;
}

/** A new ticket of our own, from the course-login fixture. */
async function newTicket() {
  const email = { ...(await loadInboundFixture("course-login.json")), messageId: `drafts-${run}-${++n}@helpdesk.test` };
  const { ticketId } = await receiveInboundMessage(prisma, email);
  return prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } });
}

const base = (ticketId: number) => `/api/tickets/${ticketId}/drafts`;
const post = (a: Agent, path: string, body: object) => a.post(path).set("Origin", ORIGIN).send(body);
const patch = (a: Agent, path: string, body: object) => a.patch(path).set("Origin", ORIGIN).send(body);

async function createDraft(ticketId: number, body = "שלום, בדקנו את החשבון שלך ואיפסנו את הגישה לקורס.") {
  const res = await post(agent, base(ticketId), { body });
  expect(res.status).toBe(201);
  return res.body.draft as { id: number; body: string; version: number; status: string };
}

/** Rows an approval may create, for "nothing new was created" checks. */
async function counts(ticketId: number) {
  return {
    messages: await prisma.message.count({ where: { ticketId } }),
    outbound: await prisma.message.count({ where: { ticketId, direction: "OUTBOUND" } }),
    outbox: await prisma.outboxItem.count({ where: { ticketId } }),
    approved: await prisma.draft.count({ where: { ticketId, status: "APPROVED" } }),
    audit: await prisma.auditEvent.count({ where: { ticketId } }),
  };
}

beforeAll(async () => {
  agent = await signIn(process.env.SEED_AGENT_EMAIL!, process.env.SEED_AGENT_PASSWORD!);
  admin = await signIn(process.env.ADMIN_EMAIL!, process.env.ADMIN_PASSWORD!);
  agentId = (await prisma.user.findUniqueOrThrow({ where: { email: process.env.SEED_AGENT_EMAIL! } })).id;
});

afterAll(async () => {
  for (const a of [agent, admin]) await a.post("/api/auth/sign-out").set("Origin", ORIGIN).send({});
  await prisma.$disconnect();
});

describe("save, edit and preview a draft", () => {
  it("saves a draft for the ticket; the server sets the author", async () => {
    const ticket = await newTicket();
    const draft = await createDraft(ticket.id);
    expect(draft).toMatchObject({ status: "DRAFT", version: 1 });
    const stored = await prisma.draft.findUniqueOrThrow({ where: { id: draft.id } });
    expect(stored).toMatchObject({ ticketId: ticket.id, authorId: agentId, messageId: null });
    const list = await agent.get(base(ticket.id));
    expect(list.body.drafts.map((d: { id: number }) => d.id)).toEqual([draft.id]);
  });

  it("never accepts a recipient (or any other extra field) from the client", async () => {
    const ticket = await newTicket();
    for (const extra of [{ to: "attacker@example.test" }, { recipient: "x@example.test" }, { toEmail: "x@example.test" }, { authorId: "someone" }]) {
      const res = await post(agent, base(ticket.id), { body: "Hi", ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(400);
    }
    expect(await prisma.draft.count({ where: { ticketId: ticket.id } })).toBe(0);
  });

  it("previews with the recipient and subject taken from the ticket", async () => {
    const ticket = await newTicket();
    const draft = await createDraft(ticket.id, "line one\nline two");
    const res = await agent.get(`${base(ticket.id)}/${draft.id}/preview`);
    expect(res.status).toBe(200);
    expect(res.body.preview).toEqual({ to: ticket.requesterEmail, toName: ticket.requesterName, subject: `Re: ${ticket.subject}`, body: "line one\nline two" });
  });

  it("edits with the current version; a stale version gets 409 and doesn't overwrite", async () => {
    const ticket = await newTicket();
    const draft = await createDraft(ticket.id);
    const edited = await patch(agent, `${base(ticket.id)}/${draft.id}`, { body: "גרסה מעודכנת", version: 1 });
    expect(edited.status).toBe(200);
    expect(edited.body.draft).toMatchObject({ body: "גרסה מעודכנת", version: 2 });
    const stale = await patch(agent, `${base(ticket.id)}/${draft.id}`, { body: "stale overwrite", version: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("STALE_VERSION");
    expect((await prisma.draft.findUniqueOrThrow({ where: { id: draft.id } })).body).toBe("גרסה מעודכנת");
  });

  it("rejects an empty body, a missing version and a draft from another ticket", async () => {
    const ticket = await newTicket();
    const other = await newTicket();
    const draft = await createDraft(ticket.id);
    expect((await post(agent, base(ticket.id), { body: "   " })).status).toBe(400);
    expect((await patch(agent, `${base(ticket.id)}/${draft.id}`, { body: "x" })).status).toBe(400);
    expect((await patch(agent, `${base(other.id)}/${draft.id}`, { body: "x", version: 1 })).status).toBe(404);
    expect((await agent.get(`${base(other.id)}/${draft.id}/preview`)).status).toBe(404);
  });

  it("needs a session (401) and the client's Origin for writes (403)", async () => {
    const ticket = await newTicket();
    expect((await request(app).get(base(ticket.id))).status).toBe(401);
    expect((await request(app).post(base(ticket.id)).set("Origin", ORIGIN).send({ body: "x" })).status).toBe(401);
    expect((await agent.post(base(ticket.id)).set("Origin", "http://evil.example").send({ body: "x" })).status).toBe(403);
    expect((await agent.post(base(ticket.id)).send({ body: "x" })).status).toBe(403);
    expect(await prisma.draft.count({ where: { ticketId: ticket.id } })).toBe(0);
  });

  it("a closed ticket can't get new or edited drafts", async () => {
    const ticket = await newTicket();
    const draft = await createDraft(ticket.id);
    for (const status of ["RESOLVED", "CLOSED"] as const) {
      const { version } = await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } });
      expect((await patch(admin, `/api/tickets/${ticket.id}`, { version, status })).status).toBe(200);
    }
    const created = await post(agent, base(ticket.id), { body: "late reply" });
    expect(created.status).toBe(400);
    expect(created.body.code).toBe("TICKET_CLOSED");
    expect((await patch(agent, `${base(ticket.id)}/${draft.id}`, { body: "x", version: 1 })).body.code).toBe("TICKET_CLOSED");
    const approve = await post(agent, `${base(ticket.id)}/${draft.id}/approve`, { actionId: randomUUID(), body: draft.body });
    expect(approve.body.code).toBe("TICKET_CLOSED");
    expect((await counts(ticket.id)).outbox).toBe(0);
  });
});

describe("approve a draft", () => {
  it("creates the outbound message and one outbox item in one go, addressed to the requester", async () => {
    const ticket = await newTicket();
    const draft = await createDraft(ticket.id);
    const before = await counts(ticket.id);
    const actionId = randomUUID();

    const res = await post(agent, `${base(ticket.id)}/${draft.id}/approve`, { actionId, body: draft.body });

    expect(res.status).toBe(201);
    expect(res.body.replayed).toBe(false);
    expect(res.body.outbox).toMatchObject({ status: "PENDING", toEmail: ticket.requesterEmail, subject: `Re: ${ticket.subject}`, actionId });
    const message = await prisma.message.findUniqueOrThrow({ where: { id: res.body.message.id }, include: { outboxItem: true, draft: true } });
    expect(message).toMatchObject({ ticketId: ticket.id, direction: "OUTBOUND", sender: "AGENT", authorId: agentId, body: draft.body, provider: null, externalMessageId: null });
    expect(message.outboxItem?.id).toBe(res.body.outbox.id);
    expect(message.draft).toMatchObject({ id: draft.id, status: "APPROVED", approvedById: agentId });
    expect(await counts(ticket.id)).toEqual({ ...before, messages: before.messages + 1, outbound: 1, outbox: 1, approved: 1, audit: before.audit + 1 });
    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { ticketId: ticket.id }, orderBy: { id: "desc" } });
    expect(audit).toMatchObject({ action: "REPLY_APPROVED", actorType: "USER", actorUserId: agentId, details: { draftId: draft.id, outboxId: res.body.outbox.id } });
    const after = await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } });
    expect(after.status).toBe(ticket.status);
    expect(after.version).toBe(ticket.version);
  });

  it("repeating the same action id creates nothing new and returns the same result", async () => {
    const ticket = await newTicket();
    const draft = await createDraft(ticket.id);
    const actionId = randomUUID();
    const first = await post(agent, `${base(ticket.id)}/${draft.id}/approve`, { actionId, body: draft.body });
    const afterFirst = await counts(ticket.id);

    const again = await post(agent, `${base(ticket.id)}/${draft.id}/approve`, { actionId, body: draft.body });

    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
    expect(again.body.outbox.id).toBe(first.body.outbox.id);
    expect(again.body.message.id).toBe(first.body.message.id);
    expect(await counts(ticket.id)).toEqual(afterFirst);
  });

  it("the same action id with different content is rejected and changes nothing", async () => {
    const ticket = await newTicket();
    const draft = await createDraft(ticket.id);
    const other = await createDraft(ticket.id, "טיוטה אחרת");
    const actionId = randomUUID();
    await post(agent, `${base(ticket.id)}/${draft.id}/approve`, { actionId, body: draft.body });
    const afterFirst = await counts(ticket.id);

    const differentBody = await post(agent, `${base(ticket.id)}/${draft.id}/approve`, { actionId, body: `${draft.body} (שונה)` });
    expect(differentBody.status).toBe(409);
    expect(differentBody.body.code).toBe("ACTION_ID_REUSED");
    const differentDraft = await post(agent, `${base(ticket.id)}/${other.id}/approve`, { actionId, body: other.body });
    expect(differentDraft.status).toBe(409);
    expect(differentDraft.body.code).toBe("ACTION_ID_REUSED");

    expect(await counts(ticket.id)).toEqual(afterFirst);
    expect((await prisma.draft.findUniqueOrThrow({ where: { id: other.id } })).status).toBe("DRAFT");
  });

  it("an approved draft can't be approved again with a new action id, or edited", async () => {
    const ticket = await newTicket();
    const draft = await createDraft(ticket.id);
    await post(agent, `${base(ticket.id)}/${draft.id}/approve`, { actionId: randomUUID(), body: draft.body });
    const afterFirst = await counts(ticket.id);

    const second = await post(agent, `${base(ticket.id)}/${draft.id}/approve`, { actionId: randomUUID(), body: draft.body });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe("ALREADY_APPROVED");
    const edit = await patch(agent, `${base(ticket.id)}/${draft.id}`, { body: "changed after sending", version: 1 });
    expect(edit.status).toBe(409);
    expect(edit.body.code).toBe("DRAFT_APPROVED");
    expect(await counts(ticket.id)).toEqual(afterFirst);
  });

  it("refuses to approve text that differs from the saved draft (edited after preview)", async () => {
    const ticket = await newTicket();
    const draft = await createDraft(ticket.id);
    const previewed = draft.body;
    await patch(agent, `${base(ticket.id)}/${draft.id}`, { body: "someone changed it", version: 1 });
    const before = await counts(ticket.id);
    const res = await post(agent, `${base(ticket.id)}/${draft.id}/approve`, { actionId: randomUUID(), body: previewed });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("DRAFT_CHANGED");
    expect(await counts(ticket.id)).toEqual(before);
  });

  it("rejects a bad action id or extra fields (such as a recipient) without creating anything", async () => {
    const ticket = await newTicket();
    const draft = await createDraft(ticket.id);
    const path = `${base(ticket.id)}/${draft.id}/approve`;
    for (const body of [{ body: draft.body }, { actionId: "short", body: draft.body }, { actionId: "bad id with spaces!", body: draft.body }, { actionId: randomUUID(), body: draft.body, to: "attacker@example.test" }]) {
      expect((await post(agent, path, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await counts(ticket.id)).outbox).toBe(0);
  });

  it("the same action id sent several times at once creates exactly one message and outbox item", async () => {
    const ticket = await newTicket();
    const draft = await createDraft(ticket.id);
    const actionId = randomUUID();
    const results = await Promise.all([1, 2, 3, 4].map(() => post(agent, `${base(ticket.id)}/${draft.id}/approve`, { actionId, body: draft.body })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 201]);
    expect(new Set(results.map((r) => r.body.outbox.id)).size).toBe(1);
    expect(await counts(ticket.id)).toMatchObject({ outbound: 1, outbox: 1, approved: 1 });
  });

  it("different action ids approving the same draft at once: one wins, the rest get 409", async () => {
    const ticket = await newTicket();
    const draft = await createDraft(ticket.id);
    const results = await Promise.all([1, 2, 3].map(() => post(agent, `${base(ticket.id)}/${draft.id}/approve`, { actionId: randomUUID(), body: draft.body })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    expect(await counts(ticket.id)).toMatchObject({ outbound: 1, outbox: 1, approved: 1 });
  });
});
