// Smoke test: the app runs against the test database, and a seeded user can sign in and read
// the demo tickets. It changes no data except a login session, which it signs out again.
// Needs `npm run test:setup` first.
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db.js";

const origin = process.env.CLIENT_ORIGIN!;

describe("smoke (test database)", () => {
  afterAll(() => prisma.$disconnect());

  it("is connected to the test database, never the dev one", async () => {
    const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
    expect(db).toBe("helpdesk_test");
  });

  it("reports healthy", async () => {
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok", database: "connected" });
  });

  it("lets the seeded admin sign in and list the demo tickets", async () => {
    const agent = request.agent(app); // keeps the session cookie between requests
    const signIn = await agent
      .post("/api/auth/sign-in/email")
      .set("Origin", origin)
      .send({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
    expect(signIn.status).toBe(200);

    const me = await agent.get("/api/me");
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({ email: process.env.ADMIN_EMAIL, role: "ADMIN" });

    const tickets = await agent.get("/api/tickets");
    expect(tickets.status).toBe(200);
    expect(tickets.body.tickets.map((t: { subject: string }) => t.subject)).toContain("לא מצליח להיכנס לקורס");

    expect((await request(app).get("/api/tickets")).status).toBe(401); // no cookie

    const signOut = await agent.post("/api/auth/sign-out").set("Origin", origin).send({});
    expect(signOut.status).toBe(200);
    expect((await agent.get("/api/me")).status).toBe(401);
  });
});
