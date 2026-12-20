// Outbox worker with MAIL_MODE=mock (test database only). Each test has its own ticket; the
// requester address drives the mock (mock-fail…, mock-retry…, mock-unknown…, mock-lost…).
// Every worker call is scoped to that ticket, so other tests' outbox items are never touched.
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db.js";
import { loadInboundFixture } from "../src/demo-data.js";
import { receiveInboundMessage } from "../src/inbound.js";
import { createMockProvider, mailProviderFor, type MailProvider } from "../src/mail/provider.js";
import { claimNext, drain, sweepStale } from "../src/outbox/worker.js";

const ORIGIN = process.env.CLIENT_ORIGIN!;
const run = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let n = 0;
type Agent = ReturnType<typeof request.agent>;
let agent: Agent;
let admin: Agent;

async function signIn(email: string, password: string) {
  const a = request.agent(app);
  expect((await a.post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email, password })).status).toBe(200);
  return a;
}

/** A ticket from `requester` with one saved draft; returns ids and the draft body. */
async function ticketWithDraft(requesterPrefix = "student") {
  const fixture = await loadInboundFixture("course-login.json");
  const { ticketId } = await receiveInboundMessage(prisma, {
    ...fixture,
    messageId: `outbox-${run}-${++n}@helpdesk.test`,
    from: `${requesterPrefix}-${run}-${n}@example.test`,
  });
  const res = await agent.post(`/api/tickets/${ticketId}/drafts`).set("Origin", ORIGIN).send({ body: `תשובה לבדיקה ${n}` });
  expect(res.status).toBe(201);
  return { ticketId, draftId: res.body.draft.id as number, body: res.body.draft.body as string };
}

const approve = (t: { ticketId: number; draftId: number; body: string }, actionId: string) =>
  agent.post(`/api/tickets/${t.ticketId}/drafts/${t.draftId}/approve`).set("Origin", ORIGIN).send({ actionId, body: t.body });

const outboxOf = (ticketId: number) => prisma.outboxItem.findMany({ where: { ticketId }, include: { message: true } });
const actions = async (ticketId: number) => (await prisma.auditEvent.findMany({ where: { ticketId }, orderBy: { id: "asc" } })).map((e) => e.action);
const work = (provider: MailProvider, ticketId: number, extra: Partial<Parameters<typeof drain>[2]> = {}) =>
  drain(prisma, provider, { workerId: `test-${randomUUID()}`, scope: { ticketIds: [ticketId] }, ...extra });

beforeAll(async () => {
  agent = await signIn(process.env.SEED_AGENT_EMAIL!, process.env.SEED_AGENT_PASSWORD!);
  admin = await signIn(process.env.ADMIN_EMAIL!, process.env.ADMIN_PASSWORD!);
});

afterAll(async () => {
  for (const a of [agent, admin]) await a.post("/api/auth/sign-out").set("Origin", ORIGIN).send({});
  await prisma.$disconnect();
});

describe("MAIL_MODE", () => {
  it("only mock is accepted; the worker refuses to start otherwise", () => {
    expect(mailProviderFor("mock").name).toBe("mock");
    expect(() => mailProviderFor(undefined)).toThrow(/MAIL_MODE must be "mock"/);
    expect(() => mailProviderFor("smtp")).toThrow(/MAIL_MODE must be "mock"/);
  });
});

describe("sending", () => {
  it("a double approve gives exactly one mock result, saved on the message", async () => {
    const t = await ticketWithDraft();
    const actionId = randomUUID();
    expect((await approve(t, actionId)).status).toBe(201);
    expect((await approve(t, actionId)).status).toBe(200); // same action again
    const concurrent = await Promise.all([1, 2, 3].map(() => approve(t, actionId)));
    expect(concurrent.every((r) => r.status === 200)).toBe(true);

    const mock = createMockProvider();
    const first = await work(mock, t.ticketId);
    const second = await work(mock, t.ticketId);

    expect(first.sent).toBe(1);
    expect(second.sent).toBe(0);
    expect(mock.calls).toHaveLength(1);
    expect(mock.deliveries).toHaveLength(1);
    const [item] = await outboxOf(t.ticketId);
    expect(item).toMatchObject({ status: "SENT", attempts: 1, provider: "mock", lastError: null });
    expect(item.sentAt).not.toBeNull();
    expect(item.message).toMatchObject({ provider: "mock", externalMessageId: mock.deliveries[0].providerMessageId });
    expect(mock.calls[0]).toMatchObject({ to: item.toEmail, subject: item.subject, body: t.body, idempotencyKey: actionId });
    expect(await actions(t.ticketId)).toEqual(["TICKET_CREATED", "REPLY_APPROVED", "REPLY_SENT"]);
  });

  it("two different action ids approving at once still give one outbox item and one mock result", async () => {
    const t = await ticketWithDraft();
    const results = await Promise.all([1, 2].map(() => approve(t, randomUUID())));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const mock = createMockProvider();
    await work(mock, t.ticketId);
    expect(mock.deliveries).toHaveLength(1);
    expect(await outboxOf(t.ticketId)).toHaveLength(1);
  });

  it("two workers running at the same time never send the same item twice", async () => {
    const t = await ticketWithDraft();
    await approve(t, randomUUID());
    const mock = createMockProvider();
    const [a, b] = await Promise.all([work(mock, t.ticketId), work(mock, t.ticketId)]);
    expect(a.sent + b.sent).toBe(1);
    expect(mock.calls).toHaveLength(1);
  });

  it("the provider id is unique per provider: a second message can't reuse it", async () => {
    const t = await ticketWithDraft();
    await approve(t, randomUUID());
    const mock = createMockProvider();
    await work(mock, t.ticketId);
    const [item] = await outboxOf(t.ticketId);
    const other = await prisma.message.findFirstOrThrow({ where: { ticketId: t.ticketId, direction: "INBOUND" } });
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.message.update({ where: { id: other.id }, data: { provider: "mock", externalMessageId: item.message.externalMessageId } });
      }),
    ).rejects.toThrow();
  });
});

describe("failed and unknown results", () => {
  it("a rejection becomes FAILED, nothing is saved as sent, and it isn't retried", async () => {
    const t = await ticketWithDraft("mock-fail");
    await approve(t, randomUUID());
    const mock = createMockProvider();
    expect((await work(mock, t.ticketId)).failed).toBe(1);
    expect((await work(mock, t.ticketId)).failed).toBe(0);
    expect(mock.calls).toHaveLength(1);
    const [item] = await outboxOf(t.ticketId);
    expect(item).toMatchObject({ status: "FAILED", attempts: 1, lastError: "Mock provider rejected the recipient." });
    expect(item.message.externalMessageId).toBeNull();
    expect((await actions(t.ticketId)).at(-1)).toBe("REPLY_SEND_FAILED");
  });

  it("a temporary failure waits (backoff), retries, and becomes FAILED after the last attempt", async () => {
    const t = await ticketWithDraft("mock-retry");
    await approve(t, randomUUID());
    const mock = createMockProvider();

    expect((await work(mock, t.ticketId)).retry).toBe(1);
    let [item] = await outboxOf(t.ticketId);
    expect(item.status).toBe("PENDING");
    expect(item.nextAttemptAt.getTime()).toBeGreaterThan(Date.now()); // default 30 s backoff
    expect((await work(mock, t.ticketId)).retry).toBe(0); // not due yet
    expect(mock.calls).toHaveLength(1);

    // Without backoff: attempt 2 retries again, attempt 3 (the last) fails for good.
    const noWait = { retryDelayMs: () => 0 };
    await prisma.$executeRaw`UPDATE outbox SET "nextAttemptAt" = now() WHERE id = ${item.id}`; // this test's own item: skip the 30 s wait
    expect((await work(mock, t.ticketId, noWait)).retry).toBe(1);
    expect((await work(mock, t.ticketId, noWait)).failed).toBe(1);
    [item] = await outboxOf(t.ticketId);
    expect(item).toMatchObject({ status: "FAILED", attempts: 3 });
    expect(mock.calls).toHaveLength(3);
    expect(mock.deliveries).toHaveLength(0);
  });

  it("an error from the provider becomes UNKNOWN and is never resent automatically", async () => {
    const t = await ticketWithDraft("mock-unknown");
    await approve(t, randomUUID());
    const mock = createMockProvider();
    expect((await work(mock, t.ticketId)).unknown).toBe(1);
    for (let i = 0; i < 3; i++) await work(mock, t.ticketId);
    expect(mock.calls).toHaveLength(1);
    const [item] = await outboxOf(t.ticketId);
    expect(item).toMatchObject({ status: "UNKNOWN", lastError: "Mock provider timed out before answering." });
    expect((await actions(t.ticketId)).at(-1)).toBe("REPLY_SEND_UNKNOWN");
  });

  it("no answer within the timeout becomes UNKNOWN", async () => {
    const t = await ticketWithDraft();
    await approve(t, randomUUID());
    const hanging: MailProvider = { name: "mock", send: () => new Promise(() => {}) };
    expect((await work(hanging, t.ticketId, { sendTimeoutMs: 50 })).unknown).toBe(1);
    expect((await outboxOf(t.ticketId))[0].lastError).toMatch(/No answer from the mail provider/);
  });

  it("a worker crash mid-send leaves the item SENDING; after the lease it becomes UNKNOWN, never PENDING", async () => {
    const t = await ticketWithDraft();
    await approve(t, randomUUID());
    const crashed = await claimNext(prisma, { workerId: "crashed-worker", scope: { ticketIds: [t.ticketId] } }); // claimed, then "crashed"
    expect(crashed).not.toBeNull();
    expect((await outboxOf(t.ticketId))[0]).toMatchObject({ status: "SENDING", claimedBy: "crashed-worker", attempts: 1 });

    const mock = createMockProvider();
    await work(mock, t.ticketId); // lease (2 min) not over: left alone, not resent
    expect((await outboxOf(t.ticketId))[0].status).toBe("SENDING");

    expect(await sweepStale(prisma, { leaseMs: 0, scope: { ticketIds: [t.ticketId] } })).toBe(1);
    const [item] = await outboxOf(t.ticketId);
    expect(item.status).toBe("UNKNOWN");
    expect(item.lastError).toMatch(/worker stopped while sending/i);
    await work(mock, t.ticketId);
    expect(mock.calls).toHaveLength(0);
    expect((await actions(t.ticketId)).at(-1)).toBe("REPLY_SEND_UNKNOWN");
  });
});

describe("admin view and recovery", () => {
  it("lists FAILED and UNKNOWN items for admins only", async () => {
    const failed = await ticketWithDraft("mock-fail");
    const unknown = await ticketWithDraft("mock-unknown");
    await approve(failed, randomUUID());
    await approve(unknown, randomUUID());
    const mock = createMockProvider();
    await work(mock, failed.ticketId);
    await work(mock, unknown.ticketId);

    const res = await admin.get("/api/outbox");
    expect(res.status).toBe(200);
    const mine = res.body.items.filter((i: { ticket: { id: number } }) => [failed.ticketId, unknown.ticketId].includes(i.ticket.id));
    expect(mine.map((i: { status: string }) => i.status).sort()).toEqual(["FAILED", "UNKNOWN"]);
    expect(res.body.items.every((i: { status: string }) => ["FAILED", "UNKNOWN"].includes(i.status))).toBe(true);
    expect(res.body.counts.FAILED).toBeGreaterThanOrEqual(1);
    expect((await agent.get("/api/outbox")).status).toBe(403);
    expect((await request(app).get("/api/outbox")).status).toBe(401);
  });

  it("retrying an UNKNOWN item that had actually been delivered doesn't deliver it twice", async () => {
    const t = await ticketWithDraft("mock-lost"); // delivered, then the answer was lost
    await approve(t, randomUUID());
    const mock = createMockProvider();
    await work(mock, t.ticketId);
    let [item] = await outboxOf(t.ticketId);
    expect(item.status).toBe("UNKNOWN");
    expect(mock.deliveries).toHaveLength(1);

    const retry = await admin.post(`/api/outbox/${item.id}/retry`).set("Origin", ORIGIN).send({ expectedStatus: "UNKNOWN" });
    expect(retry.status).toBe(200);
    expect(retry.body.item.status).toBe("PENDING");
    expect((await work(mock, t.ticketId)).sent).toBe(1);

    [item] = await outboxOf(t.ticketId);
    expect(item.status).toBe("SENT");
    expect(mock.deliveries).toHaveLength(1); // same idempotency key → same id, no second email
    expect(item.message.externalMessageId).toBe(mock.deliveries[0].providerMessageId);
    expect(await actions(t.ticketId)).toEqual(["TICKET_CREATED", "REPLY_APPROVED", "REPLY_SEND_UNKNOWN", "REPLY_RESEND_REQUESTED", "REPLY_SENT"]);
  });

  it("an admin can mark an UNKNOWN item as sent with the provider's id; nothing is sent", async () => {
    const t = await ticketWithDraft("mock-unknown");
    await approve(t, randomUUID());
    const mock = createMockProvider();
    await work(mock, t.ticketId);
    const [item] = await outboxOf(t.ticketId);
    const providerMessageId = `mock-verified-${run}-${n}`;

    const res = await admin.post(`/api/outbox/${item.id}/mark-sent`).set("Origin", ORIGIN).send({ expectedStatus: "UNKNOWN", providerMessageId });
    expect(res.status).toBe(200);
    expect(res.body.item).toMatchObject({ status: "SENT", message: { externalMessageId: providerMessageId } });
    const again = await admin.post(`/api/outbox/${item.id}/mark-sent`).set("Origin", ORIGIN).send({ expectedStatus: "UNKNOWN", providerMessageId });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("STATUS_CHANGED");
    await work(mock, t.ticketId);
    expect(mock.calls).toHaveLength(1);
    expect((await actions(t.ticketId)).at(-1)).toBe("REPLY_MARKED_SENT");

    // The same provider id can't be claimed by another item.
    const other = await ticketWithDraft("mock-unknown");
    await approve(other, randomUUID());
    await work(mock, other.ticketId);
    const [otherItem] = await outboxOf(other.ticketId);
    const dup = await admin.post(`/api/outbox/${otherItem.id}/mark-sent`).set("Origin", ORIGIN).send({ expectedStatus: "UNKNOWN", providerMessageId });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe("PROVIDER_ID_TAKEN");
    expect((await outboxOf(other.ticketId))[0].status).toBe("UNKNOWN");
  });

  it("recovery actions are admin-only, need the trusted Origin and the status the admin saw", async () => {
    const t = await ticketWithDraft("mock-fail");
    await approve(t, randomUUID());
    await work(createMockProvider(), t.ticketId);
    const [item] = await outboxOf(t.ticketId);
    const path = `/api/outbox/${item.id}/retry`;
    expect((await agent.post(path).set("Origin", ORIGIN).send({ expectedStatus: "FAILED" })).status).toBe(403);
    expect((await admin.post(path).set("Origin", "http://evil.example").send({ expectedStatus: "FAILED" })).status).toBe(403);
    expect((await admin.post(path).set("Origin", ORIGIN).send({})).status).toBe(400);
    expect((await admin.post(path).set("Origin", ORIGIN).send({ expectedStatus: "UNKNOWN" })).body.code).toBe("STATUS_CHANGED");
    expect((await admin.post(`/api/outbox/${item.id}/mark-sent`).set("Origin", ORIGIN).send({ expectedStatus: "FAILED", providerMessageId: "x" })).status).toBe(400);
    expect((await outboxOf(t.ticketId))[0].status).toBe("FAILED");
  });
});
