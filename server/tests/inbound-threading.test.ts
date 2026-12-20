// Reply threading in receiveInboundMessage (test database only).
// Each test creates its own original ticket with a run-unique message id, then sends a reply
// built from a fixture in fixtures/inbound/replies (the fixture's demo ids are swapped for the
// test's own). Demo tickets are never touched. Tickets can't be deleted, so the tickets made
// here stay in helpdesk_test; they never collide because every id is unique per run.
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db.js";
import { loadInboundFixture } from "../src/demo-data.js";
import { receiveInboundMessage, type InboundMessageConfig } from "../src/inbound.js";

const ORIGIN = process.env.CLIENT_ORIGIN!;
const run = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let counter = 0;
const uniqueId = (label: string) => `test-${label}-${run}-${++counter}@helpdesk.test`;
let admin: ReturnType<typeof request.agent>;

/** A new original ticket from a demo fixture, with its own message id. */
async function original(file: string) {
  const email = { ...(await loadInboundFixture(file)), messageId: uniqueId("original") };
  const result = await receiveInboundMessage(prisma, email);
  expect(result.outcome).toBe("CREATED");
  return { ...result, messageId: email.messageId, from: email.from };
}

/** A reply fixture whose references point at `refersTo` instead of the demo message id. */
async function replyFixture(file: string, refersTo: string | undefined, overrides: Partial<InboundMessageConfig> = {}) {
  const fixture = await loadInboundFixture(`replies/${file}`);
  const swap = (v: string) => v.replace(/course-[a-z]+-\d+/, refersTo ?? "");
  return {
    ...fixture,
    messageId: uniqueId("reply"),
    inReplyTo: fixture.inReplyTo && refersTo ? swap(fixture.inReplyTo) : undefined,
    references: refersTo ? (Array.isArray(fixture.references) ? fixture.references.map(swap) : fixture.references && swap(fixture.references)) : undefined,
    ...overrides,
  } satisfies InboundMessageConfig;
}

const ticket = (id: number) =>
  prisma.ticket.findUniqueOrThrow({
    where: { id },
    include: { messages: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] }, auditEvents: { orderBy: { id: "asc" } } },
  });

/** Changes a ticket's status through the real API (as the seeded admin). */
async function setStatus(id: number, status: "RESOLVED" | "CLOSED") {
  const { version } = await prisma.ticket.findUniqueOrThrow({ where: { id } });
  const res = await admin.patch(`/api/tickets/${id}`).set("Origin", ORIGIN).send({ version, status });
  expect(res.status).toBe(200);
}

beforeAll(async () => {
  admin = request.agent(app);
  const res = await admin.post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
  expect(res.status).toBe(200);
});

afterAll(async () => {
  await admin.post("/api/auth/sign-out").set("Origin", ORIGIN).send({});
  await prisma.$disconnect();
});

describe("1. reply from the same sender to a ticket that isn't closed", () => {
  it("is added to the thread; status and version don't change", async () => {
    const orig = await original("course-login.json");
    const before = await ticket(orig.ticketId);
    const ticketsBefore = await prisma.ticket.count();

    const reply = await replyFixture("reply-same-sender.json", orig.messageId);
    const result = await receiveInboundMessage(prisma, reply);

    expect(result).toMatchObject({ outcome: "THREADED", ticketId: orig.ticketId, created: false });
    const after = await ticket(orig.ticketId);
    expect(after.messages.map((m) => m.externalMessageId)).toEqual([orig.messageId, reply.messageId]);
    expect(after.messages[1]).toMatchObject({ direction: "INBOUND", sender: "CUSTOMER", body: reply.body });
    expect(after.status).toBe("OPEN");
    expect(after.version).toBe(before.version);
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    expect(after.auditEvents.at(-1)).toMatchObject({ action: "REPLY_RECEIVED", actorType: "SYSTEM", actorUserId: null });
    expect(await prisma.ticket.count()).toBe(ticketsBefore);

    // The same reply delivered again changes nothing (provider + messageId stay unique).
    expect(await receiveInboundMessage(prisma, reply)).toMatchObject({ outcome: "DUPLICATE", ticketId: orig.ticketId });
    expect((await ticket(orig.ticketId)).messages).toHaveLength(2);
  });

  it("doesn't reopen a RESOLVED ticket", async () => {
    const orig = await original("course-login.json");
    await setStatus(orig.ticketId, "RESOLVED");
    const { version } = await ticket(orig.ticketId);
    const result = await receiveInboundMessage(prisma, await replyFixture("reply-same-sender.json", orig.messageId));
    expect(result.outcome).toBe("THREADED");
    const after = await ticket(orig.ticketId);
    expect(after.status).toBe("RESOLVED");
    expect(after.version).toBe(version);
    expect(after.messages).toHaveLength(2);
  });

  it("matches through References alone, with or without angle brackets, and ignores case in the sender", async () => {
    const orig = await original("course-login.json");
    const result = await receiveInboundMessage(
      prisma,
      await replyFixture("reply-same-sender.json", orig.messageId, {
        inReplyTo: `<${uniqueId("unknown")}>`, // not a message we know
        references: `<${uniqueId("older-unknown")}> <${orig.messageId}>`,
        from: orig.from.toUpperCase(),
      }),
    );
    expect(result).toMatchObject({ outcome: "THREADED", ticketId: orig.ticketId });
  });

  it("delivered several times at once, it is stored once", async () => {
    const orig = await original("course-login.json");
    const reply = await replyFixture("reply-same-sender.json", orig.messageId);
    const results = await Promise.all([1, 2, 3].map(() => receiveInboundMessage(prisma, reply)));
    expect(results.filter((r) => r.outcome === "THREADED")).toHaveLength(1);
    expect(results.every((r) => r.ticketId === orig.ticketId)).toBe(true);
    expect((await ticket(orig.ticketId)).messages).toHaveLength(2);
  });
});

describe("2. reply from the same sender to a CLOSED ticket", () => {
  it("creates a new OPEN ticket whose parent is the closed one; the closed ticket is untouched", async () => {
    const orig = await original("course-refund.json");
    await setStatus(orig.ticketId, "RESOLVED");
    await setStatus(orig.ticketId, "CLOSED");
    const closedBefore = await ticket(orig.ticketId);

    const reply = await replyFixture("reply-to-closed.json", orig.messageId);
    const result = await receiveInboundMessage(prisma, reply);

    expect(result).toMatchObject({ outcome: "FOLLOW_UP", created: true, parentTicketId: orig.ticketId });
    expect(result.ticketId).not.toBe(orig.ticketId);
    const followUp = await ticket(result.ticketId);
    expect(followUp).toMatchObject({ status: "OPEN", category: "GENERAL_QUESTION", parentTicketId: orig.ticketId, requesterEmail: orig.from, version: 1 });
    expect(followUp.messages.map((m) => m.externalMessageId)).toEqual([reply.messageId]);
    expect(followUp.auditEvents[0]).toMatchObject({ action: "TICKET_CREATED", actorType: "SYSTEM", details: { followUpOf: orig.ticketId } });

    const closedAfter = await ticket(orig.ticketId);
    expect(closedAfter.status).toBe("CLOSED");
    expect(closedAfter.version).toBe(closedBefore.version);
    expect(closedAfter.messages).toHaveLength(closedBefore.messages.length);
    expect(closedAfter.auditEvents).toHaveLength(closedBefore.auditEvents.length);

    // Both directions are visible through the API.
    const apiFollowUp = await admin.get(`/api/tickets/${result.ticketId}`);
    expect(apiFollowUp.body.ticket.parentTicket).toMatchObject({ id: orig.ticketId });
    const apiClosed = await admin.get(`/api/tickets/${orig.ticketId}`);
    expect(apiClosed.body.ticket.followUps.map((t: { id: number }) => t.id)).toContain(result.ticketId);
  });

  it("a later reply to the follow-up's message joins the follow-up, not a new ticket", async () => {
    const orig = await original("course-refund.json");
    await setStatus(orig.ticketId, "RESOLVED");
    await setStatus(orig.ticketId, "CLOSED");
    const firstReply = await replyFixture("reply-to-closed.json", orig.messageId);
    const followUp = await receiveInboundMessage(prisma, firstReply);

    const second = await receiveInboundMessage(
      prisma,
      await replyFixture("reply-to-closed.json", firstReply.messageId, { references: [orig.messageId, firstReply.messageId] }),
    );
    expect(second).toMatchObject({ outcome: "THREADED", ticketId: followUp.ticketId });
  });
});

describe("3. reply from a different sender", () => {
  it("is never added to the existing thread: it becomes a separate ticket", async () => {
    const orig = await original("course-login.json");
    const before = await ticket(orig.ticketId);
    const reply = await replyFixture("reply-different-sender.json", orig.messageId);
    expect(reply.from).not.toBe(orig.from);

    const result = await receiveInboundMessage(prisma, reply);

    expect(result.outcome).toBe("CREATED");
    expect(result.ticketId).not.toBe(orig.ticketId);
    const created = await ticket(result.ticketId);
    expect(created).toMatchObject({ requesterEmail: reply.from, parentTicketId: null, status: "OPEN" });
    const after = await ticket(orig.ticketId);
    expect(after.messages).toHaveLength(before.messages.length);
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
  });

  it("also when the original ticket is closed (no follow-up for someone else's thread)", async () => {
    const orig = await original("course-login.json");
    await setStatus(orig.ticketId, "RESOLVED");
    await setStatus(orig.ticketId, "CLOSED");
    const result = await receiveInboundMessage(prisma, await replyFixture("reply-different-sender.json", orig.messageId));
    expect(result.outcome).toBe("CREATED");
    expect((await ticket(result.ticketId)).parentTicketId).toBeNull();
  });

  it("skips another person's message in References and threads to the sender's own ticket", async () => {
    const mine = await original("course-login.json");
    const theirs = await receiveInboundMessage(prisma, { ...(await loadInboundFixture("replies/reply-different-sender.json")), messageId: uniqueId("theirs"), inReplyTo: undefined, references: undefined });
    const theirMessage = (await ticket(theirs.ticketId)).messages[0].externalMessageId!;
    const result = await receiveInboundMessage(
      prisma,
      await replyFixture("reply-same-sender.json", mine.messageId, { inReplyTo: theirMessage, references: [mine.messageId, theirMessage] }),
    );
    expect(result).toMatchObject({ outcome: "THREADED", ticketId: mine.ticketId });
    expect((await ticket(theirs.ticketId)).messages).toHaveLength(1);
  });
});

describe("4. same sender and a similar subject, but no known message id", () => {
  it("is not threaded: it becomes a new ticket", async () => {
    const orig = await original("course-login.json");
    const before = await ticket(orig.ticketId);
    const reply = await replyFixture("reply-subject-only.json", undefined);
    expect(reply.inReplyTo).toBeUndefined();
    expect(reply.subject).toContain(before.subject);

    const result = await receiveInboundMessage(prisma, reply);

    expect(result.outcome).toBe("CREATED");
    expect(result.ticketId).not.toBe(orig.ticketId);
    expect((await ticket(result.ticketId)).parentTicketId).toBeNull();
    expect((await ticket(orig.ticketId)).messages).toHaveLength(before.messages.length);
  });

  it("an unknown In-Reply-To with a matching subject is not enough either", async () => {
    const orig = await original("course-login.json");
    const result = await receiveInboundMessage(
      prisma,
      await replyFixture("reply-same-sender.json", orig.messageId, { inReplyTo: `<${uniqueId("never-sent")}>`, references: undefined }),
    );
    expect(result.outcome).toBe("CREATED");
    expect(result.ticketId).not.toBe(orig.ticketId);
  });
});
