// Acceptance checks 3–6 that had only manual evidence before (test database only):
// user management, intake idempotency and demo counts, list and dashboard queries, and the
// status rules. Every row is the test's own (unique ids, emails and subjects). The last-admin
// case runs in a transaction that is rolled back, so no user or role is changed for real.
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db.js";
import { DEMO_TICKETS, loadInboundFixture, seedDemoData } from "../src/demo-data.js";
import { receiveInboundMessage } from "../src/inbound.js";
import { deleteUserChecked, UserDeleteBlocked } from "../src/users.js";

const ORIGIN = process.env.CLIENT_ORIGIN!;
const run = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = `Accept-${run}`;
type Agent = ReturnType<typeof request.agent>;
const sessions: Agent[] = [];
let admin: Agent;
let adminId: string;

async function signIn(email: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email, password });
  expect(res.status, `sign-in ${email}`).toBe(200);
  sessions.push(agent);
  return agent;
}

/** A new ticket of our own (unique message id and subject marker). */
async function ticket(label: string, subjectMarker = `ACC-${run}`) {
  const base = await loadInboundFixture("course-question.json");
  const r = await receiveInboundMessage(prisma, { ...base, messageId: `acc-${label}-${run}-${randomUUID()}`, subject: `${subjectMarker} ${label}` });
  return r.ticketId;
}

beforeAll(async () => {
  admin = await signIn(process.env.ADMIN_EMAIL!, process.env.ADMIN_PASSWORD!);
  adminId = (await admin.get("/api/me")).body.user.id;
});

afterAll(async () => {
  for (const s of sessions) await s.post("/api/auth/sign-out").set("Origin", ORIGIN).send({});
  await prisma.$disconnect();
});

describe("3. user management", () => {
  it("an admin creates an agent who can sign in; the role is AGENT, set by the server", async () => {
    const email = `acc-new-${run}@example.test`;
    const res = await admin.post("/api/users").set("Origin", ORIGIN).send({ name: "Acceptance Agent", email, password: PASSWORD });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email, role: "AGENT" });
    expect(await prisma.account.count({ where: { userId: res.body.user.id, providerId: "credential" } })).toBe(1);
    const agent = await signIn(email, PASSWORD);
    expect((await agent.get("/api/me")).body.user).toMatchObject({ email, role: "AGENT" });
    await agent.post("/api/auth/sign-out").set("Origin", ORIGIN).send({});
    expect((await admin.delete(`/api/users/${res.body.user.id}`).set("Origin", ORIGIN).send({})).status).toBe(200);
  });

  it("a duplicate email (any case) is refused with no partial user or account", async () => {
    const email = `acc-dup-${run}@example.test`;
    const first = await admin.post("/api/users").set("Origin", ORIGIN).send({ name: "Dup", email, password: PASSWORD });
    expect(first.status).toBe(201);
    const before = { users: await prisma.user.count(), accounts: await prisma.account.count() };
    const again = await admin.post("/api/users").set("Origin", ORIGIN).send({ name: "Dup 2", email: email.toUpperCase(), password: PASSWORD });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("EMAIL_TAKEN");
    expect({ users: await prisma.user.count(), accounts: await prisma.account.count() }).toEqual(before);
    await admin.delete(`/api/users/${first.body.user.id}`).set("Origin", ORIGIN).send({});
  });

  it("an admin can't delete their own account", async () => {
    const res = await admin.delete(`/api/users/${adminId}`).set("Origin", ORIGIN).send({});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("SELF_DELETE");
    expect(await prisma.user.count({ where: { id: adminId } })).toBe(1);
  });

  it("the last admin can't be deleted (checked in a rolled-back transaction)", async () => {
    const someAgent = await prisma.user.findFirstOrThrow({ where: { role: "AGENT" }, select: { id: true } });
    const rollback = new Error("rollback");
    let blocked: unknown;
    await prisma
      .$transaction(async (tx) => {
        // Leave exactly one admin (only inside this transaction), then try to delete it.
        await tx.user.updateMany({ where: { role: "ADMIN", id: { not: adminId } }, data: { role: "AGENT" } });
        blocked = await deleteUserChecked(tx, someAgent.id, adminId).catch((e: unknown) => e);
        throw rollback;
      })
      .catch((e: unknown) => {
        if (e !== rollback) throw e;
      });
    expect(blocked).toBeInstanceOf(UserDeleteBlocked);
    expect((blocked as UserDeleteBlocked).code).toBe("LAST_ADMIN");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: adminId } })).role).toBe("ADMIN");
  });

  it("deleting an agent keeps their ticket history and ends their session", async () => {
    const email = `acc-history-${run}@example.test`;
    const created = await admin.post("/api/users").set("Origin", ORIGIN).send({ name: "History Agent", email, password: PASSWORD });
    const agentId = created.body.user.id as string;
    const agent = await signIn(email, PASSWORD);
    const ticketId = await ticket("history");
    const draft = (await agent.post(`/api/tickets/${ticketId}/drafts`).set("Origin", ORIGIN).send({ body: "תשובה מנציג שיימחק" })).body.draft;
    const approved = await agent.post(`/api/tickets/${ticketId}/drafts/${draft.id}/approve`).set("Origin", ORIGIN).send({ actionId: randomUUID(), body: draft.body });
    expect(approved.status).toBe(201);
    const messageId = approved.body.message.id as number;

    expect((await admin.delete(`/api/users/${agentId}`).set("Origin", ORIGIN).send({})).status).toBe(200);
    expect((await agent.get("/api/me")).status).toBe(401);
    const message = await prisma.message.findUniqueOrThrow({ where: { id: messageId }, select: { body: true, authorId: true } });
    expect(message).toEqual({ body: "תשובה מנציג שיימחק", authorId: null });
    const events = await prisma.auditEvent.findMany({ where: { ticketId }, select: { action: true, actorUserId: true } });
    expect(events.map((e) => e.action)).toEqual(expect.arrayContaining(["TICKET_CREATED", "REPLY_APPROVED"]));
    expect(events.find((e) => e.action === "REPLY_APPROVED")!.actorUserId).toBeNull();
  });
});

describe("4. intake and demo data", () => {
  it("the same new email delivered 5 times at once creates one ticket and one message", async () => {
    const base = await loadInboundFixture("course-login.json");
    const email = { ...base, messageId: `acc-parallel-${run}` };
    const results = await Promise.all(Array.from({ length: 5 }, () => receiveInboundMessage(prisma, email)));
    expect(new Set(results.map((r) => r.ticketId)).size).toBe(1);
    expect(results.filter((r) => r.outcome === "CREATED")).toHaveLength(1);
    expect(results.filter((r) => r.outcome === "DUPLICATE")).toHaveLength(4);
    expect(await prisma.message.count({ where: { provider: "fixture", externalMessageId: email.messageId } })).toBe(1);
  });

  it("the three demo fixtures start as 2 open + 1 resolved, 2 general + 1 refund; seeding again adds nothing", async () => {
    const count = <T extends string>(values: T[]) => values.reduce<Record<string, number>>((acc, v) => ({ ...acc, [v]: (acc[v] ?? 0) + 1 }), {});
    expect(count(DEMO_TICKETS.map((d) => d.status))).toEqual({ OPEN: 2, RESOLVED: 1 });
    expect(count(DEMO_TICKETS.map((d) => d.category))).toEqual({ GENERAL_QUESTION: 2, REFUND_REQUEST: 1 });
    const before = await prisma.ticket.count();
    const again = await seedDemoData(prisma);
    expect(again.map((r) => r.created)).toEqual([false, false, false]);
    expect(await prisma.ticket.count()).toBe(before);
    for (const r of again) expect(await prisma.message.count({ where: { provider: "fixture", externalMessageId: r.messageId } })).toBe(1);
  });
});

describe("5. list and dashboard", () => {
  const marker = `LIST-${run}`;
  let ids: number[] = [];

  beforeAll(async () => {
    ids = [];
    for (const label of ["a", "b", "c"]) ids.push(await ticket(label, marker)); // c is newest
    const t = await prisma.ticket.findUniqueOrThrow({ where: { id: ids[0] } });
    await admin.patch(`/api/tickets/${ids[0]}`).set("Origin", ORIGIN).send({ version: t.version, category: "TECHNICAL_QUESTION" }); // a becomes newest
  });

  it("search, filter, sort by last update and pagination work together", async () => {
    const all = (await admin.get(`/api/tickets?q=${marker}`)).body;
    expect(all.total).toBe(3);
    expect(all.tickets.map((t: { id: number }) => t.id)).toEqual([ids[0], ids[2], ids[1]]); // updatedAt desc
    const technical = (await admin.get(`/api/tickets?q=${marker}&category=TECHNICAL_QUESTION`)).body;
    expect(technical.tickets.map((t: { id: number }) => t.id)).toEqual([ids[0]]);
    expect((await admin.get(`/api/tickets?q=${marker}&status=CLOSED`)).body.total).toBe(0);
    const page1 = (await admin.get(`/api/tickets?q=${marker}&pageSize=2&page=1`)).body;
    const page2 = (await admin.get(`/api/tickets?q=${marker}&pageSize=2&page=2`)).body;
    expect([page1.totalPages, page1.tickets.length, page2.tickets.length]).toEqual([2, 2, 1]);
    expect((await admin.get(`/api/tickets?pageSize=50`)).body.pageSize).toBe(50); // the maximum; 51+ is a 400 (below)
  });

  it("bad or repeated parameters are refused with 400, not ignored", async () => {
    for (const qs of ["status=DONE", "category=x", "page=0", "pageSize=-1", "pageSize=51", "status=OPEN&status=CLOSED", `q=${"x".repeat(201)}`]) {
      expect((await admin.get(`/api/tickets?${qs}`)).status, qs).toBe(400);
    }
  });

  it("dashboard counts equal the database and the matching list totals", async () => {
    const stats = (await admin.get("/api/tickets/stats")).body;
    expect(stats.total).toBe(await prisma.ticket.count());
    expect(stats.total).toBe((await admin.get("/api/tickets")).body.total);
    for (const status of ["OPEN", "RESOLVED", "CLOSED"]) {
      expect(stats.byStatus[status], status).toBe((await admin.get(`/api/tickets?status=${status}`)).body.total);
    }
    for (const category of ["GENERAL_QUESTION", "TECHNICAL_QUESTION", "REFUND_REQUEST"]) {
      expect(stats.byCategory[category], category).toBe(await prisma.ticket.count({ where: { category: category as never } }));
    }
    expect(stats.recentOpen.length).toBeLessThanOrEqual(5);
    const recent = await prisma.ticket.findMany({ where: { id: { in: stats.recentOpen.map((t: { id: number }) => t.id) } }, select: { status: true } });
    expect(recent.every((t) => t.status === "OPEN")).toBe(true);
  });
});

describe("6. statuses and concurrency", () => {
  const patch = (id: number, body: object) => admin.patch(`/api/tickets/${id}`).set("Origin", ORIGIN).send(body);

  it("open → resolved → open → resolved → closed is saved and still there on a fresh read", async () => {
    const id = await ticket("chain");
    let version = 1;
    for (const status of ["RESOLVED", "OPEN", "RESOLVED", "CLOSED"]) {
      const res = await patch(id, { version, status });
      expect(res.status, status).toBe(200);
      version = res.body.ticket.version;
    }
    const fresh = (await admin.get(`/api/tickets/${id}`)).body.ticket;
    expect(fresh).toMatchObject({ status: "CLOSED", version: 5 });
    const changes = fresh.auditEvents.filter((e: { action: string }) => e.action === "STATUS_CHANGED").map((e: { details: { to: string } }) => e.details.to);
    expect(changes).toEqual(["RESOLVED", "OPEN", "RESOLVED", "CLOSED"]);
  });

  it("open → closed directly, any change to a closed ticket, and a stale version are refused and write nothing", async () => {
    const id = await ticket("refused");
    const events = () => prisma.auditEvent.count({ where: { ticketId: id } });
    const start = await events();
    expect((await patch(id, { version: 1, status: "CLOSED" })).body.code).toBe("INVALID_TRANSITION");
    expect((await patch(id, { version: 1, status: "RESOLVED" })).status).toBe(200);
    const stale = await patch(id, { version: 1, status: "OPEN" });
    expect([stale.status, stale.body.code, stale.body.currentVersion]).toEqual([409, "STALE_VERSION", 2]);
    expect((await patch(id, { version: 2, status: "CLOSED" })).status).toBe(200);
    for (const body of [{ version: 3, status: "OPEN" }, { version: 3, category: "REFUND_REQUEST" }]) {
      expect((await patch(id, body)).body.code).toBe("TICKET_CLOSED");
    }
    expect(await events()).toBe(start + 2); // only the two allowed changes
    expect(await prisma.ticket.findUniqueOrThrow({ where: { id }, select: { status: true, version: true, category: true } })).toEqual({
      status: "CLOSED",
      version: 3,
      category: "GENERAL_QUESTION",
    });
  });

  it("two agents saving the same version at once: exactly one wins, the other gets 409", async () => {
    const id = await ticket("race");
    const [a, b] = await Promise.all([patch(id, { version: 1, status: "RESOLVED" }), patch(id, { version: 1, category: "TECHNICAL_QUESTION" })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id } })).version).toBe(2);
  });
});
