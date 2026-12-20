// Negative authorization tests for /api/users and /api/tickets (test database only).
// Every user this file creates has a unique email and is deleted through the admin API at
// the end. Tickets are only read or left unchanged. Sessions it opens are signed out.
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db.js";
import { createUserWithPassword } from "../src/users.js";

const ORIGIN = process.env.CLIENT_ORIGIN!;
const FOREIGN = "http://evil.example";
const ADMIN = { email: process.env.ADMIN_EMAIL!, password: process.env.ADMIN_PASSWORD! };
const run = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const uniqueEmail = (label: string) => `authz-${label}-${run}@example.test`;
const PASSWORD = `Authz-${run}`;

type Session = { agent: ReturnType<typeof request.agent>; cookie: string };
const createdUserIds: string[] = [];
let admin: Session;
let agentUser: { id: string; email: string };
let agent: Session;
let ticketId: number;

/** Signs in and returns a cookie-keeping agent plus the raw Cookie header (to reuse later). */
async function signIn(email: string, password: string): Promise<Session> {
  const agent = request.agent(app);
  const res = await agent.post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email, password });
  expect(res.status, `sign-in ${email}`).toBe(200);
  const setCookie = ([] as string[]).concat(res.headers["set-cookie"] ?? []);
  return { agent, cookie: setCookie.map((c) => c.split(";")[0]).join("; ") };
}

/** A new AGENT created through the admin API (so cleanup can use the API too). */
async function createAgent(label: string) {
  const email = uniqueEmail(label);
  const res = await admin.agent.post("/api/users").set("Origin", ORIGIN).send({ name: `Authz ${label}`, email, password: PASSWORD });
  expect(res.status).toBe(201);
  createdUserIds.push(res.body.user.id);
  return { id: res.body.user.id as string, email };
}

/** What a rejected write must not change. */
async function snapshot() {
  return {
    users: await prisma.user.findMany({ select: { id: true, email: true, name: true, role: true }, orderBy: { id: "asc" } }),
    accounts: await prisma.account.count(),
    tickets: await prisma.ticket.findMany({ select: { id: true, status: true, category: true, version: true }, orderBy: { id: "asc" } }),
    auditEvents: await prisma.auditEvent.count(),
  };
}

beforeAll(async () => {
  admin = await signIn(ADMIN.email, ADMIN.password);
  agentUser = await createAgent("agent");
  agent = await signIn(agentUser.email, PASSWORD);
  ticketId = (await prisma.ticket.findFirstOrThrow({ where: { status: "OPEN" }, orderBy: { id: "asc" } })).id;
});

afterAll(async () => {
  for (const id of createdUserIds) {
    await admin.agent.delete(`/api/users/${id}`).set("Origin", ORIGIN).send({}); // 404 if a test already deleted it
  }
  await admin.agent.post("/api/auth/sign-out").set("Origin", ORIGIN).send({});
  await prisma.$disconnect();
});

describe("no session → 401", () => {
  const cases: [string, string][] = [
    ["get", "/api/me"],
    ["get", "/api/users"],
    ["get", "/api/tickets"],
    ["get", "/api/tickets/stats"],
    ["get", "/api/tickets/1"],
  ];
  it.each(cases)("%s %s", async (method, path) => {
    const res = await (request(app) as unknown as Record<string, (p: string) => request.Test>)[method](path);
    expect(res.status).toBe(401);
  });

  it("writes with a trusted Origin but no session are 401 and change nothing", async () => {
    const before = await snapshot();
    const writes = [
      request(app).post("/api/users").send({ name: "X", email: uniqueEmail("nosession"), password: PASSWORD }),
      request(app).patch(`/api/users/${agentUser.id}`).send({ name: "Hacked" }),
      request(app).delete(`/api/users/${agentUser.id}`).send({}),
      request(app).patch(`/api/tickets/${ticketId}`).send({ version: 1, status: "RESOLVED" }),
    ];
    for (const res of await Promise.all(writes.map((w) => w.set("Origin", ORIGIN)))) expect(res.status).toBe(401);
    expect(await snapshot()).toEqual(before);
  });
});

describe("agent → 403 on admin routes", () => {
  it("can read tickets (sanity check: the session works)", async () => {
    expect((await agent.agent.get("/api/tickets")).status).toBe(200);
  });

  it("gets 403 on every /api/users route and nothing changes", async () => {
    const before = await snapshot();
    const a = agent.agent;
    expect((await a.get("/api/users")).status).toBe(403);
    expect((await a.post("/api/users").set("Origin", ORIGIN).send({ name: "X", email: uniqueEmail("byagent"), password: PASSWORD })).status).toBe(403);
    expect((await a.patch(`/api/users/${agentUser.id}`).set("Origin", ORIGIN).send({ name: "Self-renamed" })).status).toBe(403);
    expect((await a.delete(`/api/users/${createdUserIds[0]}`).set("Origin", ORIGIN).send({})).status).toBe(403);
    expect(await snapshot()).toEqual(before);
  });
});

describe("a forged role changes nothing", () => {
  it("agent claiming ADMIN in query, headers or body still gets 403", async () => {
    const a = agent.agent;
    expect((await a.get("/api/users?role=ADMIN&isAdmin=true")).status).toBe(403);
    expect((await a.get("/api/users").set("X-Role", "ADMIN").set("X-User-Role", "ADMIN").set("X-Forwarded-User", ADMIN.email)).status).toBe(403);
    const before = await snapshot();
    expect((await a.post("/api/users").set("Origin", ORIGIN).send({ name: "X", email: uniqueEmail("forged"), password: PASSWORD, role: "ADMIN" })).status).toBe(403);
    expect(await snapshot()).toEqual(before);
  });

  it("agent can't promote itself through Better Auth's update-user", async () => {
    const res = await agent.agent.post("/api/auth/update-user").set("Origin", ORIGIN).send({ role: "ADMIN" });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: agentUser.id } })).role).toBe("AGENT");
    expect((await agent.agent.get("/api/users")).status).toBe(403);
  });

  it("agent can't change its own email through Better Auth", async () => {
    await agent.agent.post("/api/auth/update-user").set("Origin", ORIGIN).send({ email: ADMIN.email });
    await agent.agent.post("/api/auth/change-email").set("Origin", ORIGIN).send({ newEmail: uniqueEmail("changed") });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: agentUser.id } })).email).toBe(agentUser.email);
  });

  it("admin can't set a role when creating or editing a user", async () => {
    const before = await snapshot();
    const created = await admin.agent.post("/api/users").set("Origin", ORIGIN).send({ name: "X", email: uniqueEmail("adminrole"), password: PASSWORD, role: "ADMIN" });
    expect(created.status).toBe(400);
    const edited = await admin.agent.patch(`/api/users/${agentUser.id}`).set("Origin", ORIGIN).send({ role: "ADMIN" });
    expect(edited.status).toBe(400);
    expect(await snapshot()).toEqual(before);
  });

  it("a role field in a ticket update is rejected", async () => {
    const before = await snapshot();
    const { version } = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    const res = await agent.agent.patch(`/api/tickets/${ticketId}`).set("Origin", ORIGIN).send({ version, category: "TECHNICAL_QUESTION", role: "ADMIN" });
    expect(res.status).toBe(400);
    expect(await snapshot()).toEqual(before);
  });

  it("a role changed in the database applies on the next request (role is never cached)", async () => {
    const email = uniqueEmail("promoted");
    const user = await createUserWithPassword({ name: "Authz promoted", email, password: PASSWORD, role: "AGENT" });
    createdUserIds.push(user.id);
    const s = await signIn(email, PASSWORD);
    expect((await s.agent.get("/api/users")).status).toBe(403);
    await prisma.user.update({ where: { id: user.id }, data: { role: "ADMIN" } }); // this test's own user
    expect((await s.agent.get("/api/users")).status).toBe(200);
    await prisma.user.update({ where: { id: user.id }, data: { role: "AGENT" } });
    expect((await s.agent.get("/api/users")).status).toBe(403);
  });
});

describe("invalid or revoked session → 401", () => {
  it.each([
    ["garbage cookie", "better-auth.session_token=not-a-real-token"],
    ["well-formed but unknown token", `better-auth.session_token=${"a".repeat(32)}.${"b".repeat(43)}%3D`],
    ["empty cookie", "better-auth.session_token="],
  ])("%s", async (_label, cookie) => {
    expect((await request(app).get("/api/me").set("Cookie", cookie)).status).toBe(401);
    expect((await request(app).get("/api/tickets").set("Cookie", cookie)).status).toBe(401);
  });

  it("a tampered cookie (token or signature changed) is rejected", async () => {
    const s = await signIn(agentUser.email, PASSWORD);
    const flip = (c: string) => (c === "A" ? "B" : "A");
    // Cookie value is "<token>.<base64 signature>". Change a middle character of each part:
    // the signature's last character can carry unused padding bits, so it isn't a reliable test.
    const match = /session_token=([^.;]+)\.([^;]+)/.exec(s.cookie)!;
    const [token, signature] = [match[1], decodeURIComponent(match[2])];
    const mid = (v: string) => Math.floor(v.length / 2);
    const withValue = (t: string, sig: string) => s.cookie.replace(match[0], `session_token=${t}.${encodeURIComponent(sig)}`);
    const badToken = withValue(token.slice(0, mid(token)) + flip(token[mid(token)]) + token.slice(mid(token) + 1), signature);
    const badSignature = withValue(token, signature.slice(0, mid(signature)) + flip(signature[mid(signature)]) + signature.slice(mid(signature) + 1));
    expect((await request(app).get("/api/me").set("Cookie", s.cookie)).status).toBe(200);
    expect((await request(app).get("/api/me").set("Cookie", badToken)).status).toBe(401);
    expect((await request(app).get("/api/me").set("Cookie", badSignature)).status).toBe(401);
    await s.agent.post("/api/auth/sign-out").set("Origin", ORIGIN).send({});
  });

  it("a session cookie stops working after sign-out", async () => {
    const s = await signIn(agentUser.email, PASSWORD);
    expect((await request(app).get("/api/me").set("Cookie", s.cookie)).status).toBe(200);
    expect((await s.agent.post("/api/auth/sign-out").set("Origin", ORIGIN).send({})).status).toBe(200);
    expect((await request(app).get("/api/me").set("Cookie", s.cookie)).status).toBe(401);
  });

  it("a session revoked from another device stops working", async () => {
    // Its own user: revoking "other sessions" would also end the shared agent session.
    const user = await createAgent("revoke");
    const first = await signIn(user.email, PASSWORD);
    const second = await signIn(user.email, PASSWORD);
    const res = await second.agent.post("/api/auth/revoke-other-sessions").set("Origin", ORIGIN).send({});
    expect(res.status).toBe(200);
    expect((await request(app).get("/api/me").set("Cookie", first.cookie)).status).toBe(401);
    expect((await request(app).get("/api/me").set("Cookie", second.cookie)).status).toBe(200);
    await second.agent.post("/api/auth/sign-out").set("Origin", ORIGIN).send({});
  });
});

describe("foreign or missing Origin on writes → 403, no data change", () => {
  for (const [label, origin] of [["foreign Origin", FOREIGN], ["missing Origin", undefined]] as const) {
    it(`${label}: every write is refused`, async () => {
      const before = await snapshot();
      const { version } = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } });
      const withOrigin = (t: request.Test) => (origin ? t.set("Origin", origin) : t);
      const writes = [
        withOrigin(admin.agent.post("/api/users")).send({ name: "X", email: uniqueEmail("origin"), password: PASSWORD }),
        withOrigin(admin.agent.patch(`/api/users/${agentUser.id}`)).send({ name: "Renamed" }),
        withOrigin(admin.agent.delete(`/api/users/${agentUser.id}`)).send({}),
        withOrigin(agent.agent.patch(`/api/tickets/${ticketId}`)).send({ version, status: "RESOLVED" }),
      ];
      for (const res of await Promise.all(writes)) {
        expect(res.status).toBe(403);
        expect(res.body).toEqual({ error: "Untrusted origin." });
      }
      expect(await snapshot()).toEqual(before);
    });
  }

  it("sign-in with a foreign or missing Origin creates no session", async () => {
    const sessionsBefore = await prisma.session.count();
    expect((await request(app).post("/api/auth/sign-in/email").set("Origin", FOREIGN).send(ADMIN)).status).toBe(403);
    expect((await request(app).post("/api/auth/sign-in/email").send(ADMIN)).status).toBe(403);
    expect(await prisma.session.count()).toBe(sessionsBefore);
  });

  // Before the audit fix these all returned 200 and took effect (docs/permissions-audit.md, F1).
  for (const [label, origin] of [["foreign Origin", FOREIGN], ["missing Origin", undefined]] as const) {
    it(`Better Auth account writes are refused with a ${label}`, async () => {
      const s = await signIn(agentUser.email, PASSWORD);
      const withOrigin = (t: request.Test) => (origin ? t.set("Origin", origin) : t);
      const nameBefore = (await prisma.user.findUniqueOrThrow({ where: { id: agentUser.id } })).name;
      for (const [path, body] of [
        ["/api/auth/update-user", { name: "Renamed by CSRF" }],
        ["/api/auth/revoke-sessions", {}],
        ["/api/auth/revoke-other-sessions", {}],
        ["/api/auth/change-password", { currentPassword: PASSWORD, newPassword: `${PASSWORD}-new` }],
        ["/api/auth/sign-out", {}],
      ] as const) {
        const res = await withOrigin(s.agent.post(path)).send(body);
        expect(res.status, path).toBe(403);
      }
      expect((await prisma.user.findUniqueOrThrow({ where: { id: agentUser.id } })).name).toBe(nameBefore);
      expect((await s.agent.get("/api/me")).status).toBe(200); // still signed in, password unchanged
      await s.agent.post("/api/auth/sign-out").set("Origin", ORIGIN).send({});
      await signIn(agentUser.email, PASSWORD).then((x) => x.agent.post("/api/auth/sign-out").set("Origin", ORIGIN).send({}));
    });
  }

  it("the session cookie is HttpOnly and SameSite=Lax", async () => {
    const res = await request(app).post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email: agentUser.email, password: PASSWORD });
    const cookie = ([] as string[]).concat(res.headers["set-cookie"] ?? []).find((c) => c.includes("session_token="))!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    await request(app).post("/api/auth/sign-out").set("Origin", ORIGIN).set("Cookie", cookie.split(";")[0]).send({});
  });

  it("GET with a foreign Origin is allowed but read-only", async () => {
    expect((await agent.agent.get("/api/tickets").set("Origin", FOREIGN)).status).toBe(200);
  });
});

describe("public sign-up creates no account", () => {
  it.each([
    ["plain", {}],
    ["with role ADMIN", { role: "ADMIN" }],
  ])("%s", async (_label, extra) => {
    const before = await snapshot();
    const email = uniqueEmail("signup");
    const res = await request(app).post("/api/auth/sign-up/email").set("Origin", ORIGIN).send({ name: "Outsider", email, password: PASSWORD, ...extra });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await prisma.user.count({ where: { email } })).toBe(0);
    expect(await snapshot()).toEqual(before);
    expect((await request(app).post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email, password: PASSWORD })).status).toBe(401);
  });
});

describe("a deleted user's session stops working", () => {
  it("immediately, on every route, and the user can't sign in again", async () => {
    const victim = await createAgent("deleted");
    const s = await signIn(victim.email, PASSWORD);
    expect((await request(app).get("/api/tickets").set("Cookie", s.cookie)).status).toBe(200);

    const del = await admin.agent.delete(`/api/users/${victim.id}`).set("Origin", ORIGIN).send({});
    expect(del.status).toBe(200);
    expect(del.body.revokedSessions).toBeGreaterThanOrEqual(1);

    for (const path of ["/api/me", "/api/tickets", "/api/tickets/stats", `/api/tickets/${ticketId}`]) {
      expect((await request(app).get(path).set("Cookie", s.cookie)).status, path).toBe(401);
    }
    expect(await prisma.session.count({ where: { userId: victim.id } })).toBe(0);
    expect(await prisma.account.count({ where: { userId: victim.id } })).toBe(0);
    expect((await request(app).post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email: victim.email, password: PASSWORD })).status).toBe(401);
  });
});

describe("error responses don't leak internals", () => {
  it("malformed JSON gets a JSON 400 without a stack trace", async () => {
    const res = await agent.agent.patch(`/api/tickets/${ticketId}`).set("Origin", ORIGIN).set("Content-Type", "application/json").send("{not json");
    expect(res.status).toBe(400);
    expect(res.headers["content-type"]).toMatch(/json/);
    expect(res.text).not.toMatch(/at .*\.(js|ts):\d+|node_modules|SyntaxError/);
  });

  it("unknown API paths get a JSON 404", async () => {
    const res = await agent.agent.get("/api/no-such-route");
    expect(res.status).toBe(404);
    expect(res.headers["content-type"]).toMatch(/json/);
  });

  it("responses don't advertise the framework", async () => {
    expect((await request(app).get("/api/health")).headers["x-powered-by"]).toBeUndefined();
  });

  it("sign-in failures don't reveal whether the email exists", async () => {
    const unknown = await request(app).post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email: uniqueEmail("nobody"), password: PASSWORD });
    const wrong = await request(app).post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email: ADMIN.email, password: "wrong-password-123" });
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(unknown.body.message).toBe(wrong.body.message);
  });
});
