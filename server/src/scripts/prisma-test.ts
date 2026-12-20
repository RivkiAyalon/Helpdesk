// Prisma smoke test for tickets, messages and audit events.
// 1. Creates a ticket, an inbound message and an audit event in ONE transaction, reads
//    them back and checks the values, then rolls the transaction back. Tickets can't be
//    deleted, so rolling back is how the test leaves the database clean.
// 2. Checks that a failing transaction leaves nothing behind (atomicity).
// 3. Checks the database rules: tickets can't be deleted, inbound messages need a
//    provider id, and duplicate provider ids are rejected.
// 4. Checks the user deletion rules (deleteUserChecked): no self-delete, not the last admin,
//    not while assigned to open tickets; history is kept and sessions are revoked.
// Everything runs in transactions that are rolled back: the test never changes dev data.
// Run with: npm run db:test  (from the repo root or the server folder)
import "dotenv/config";
import { prisma } from "../db.js";
import { deleteUserChecked, UserDeleteBlocked } from "../users.js";

const sample = {
  subject: "[TEST] Cannot open course materials",
  requesterEmail: "test.student@example.com",
  requesterName: "Test Student",
  body: "Hi, the link to week 3 materials returns an error. Can you help?",
  provider: "test",
  externalMessageId: `<test-${Date.now()}@example.com>`,
};

/** Thrown on purpose to undo a transaction after its checks have run. */
class Rollback extends Error {}

const results: [string, boolean][] = [];
function check(name: string, ok: boolean) {
  results.push([name, ok]);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}`);
}

/** Runs fn and reports whether the database rejected it. */
async function rejects(fn: () => Promise<unknown>) {
  try {
    await fn();
    return false;
  } catch {
    return true;
  }
}

async function main() {
  const ticketsBefore = await prisma.ticket.count();

  console.log("1. Create a ticket, message and audit event in one transaction");
  await prisma
    .$transaction(async (tx) => {
      const created = await tx.ticket.create({
        data: {
          subject: sample.subject,
          requesterEmail: sample.requesterEmail,
          requesterName: sample.requesterName,
          messages: {
            create: {
              direction: "INBOUND",
              sender: "CUSTOMER",
              body: sample.body,
              provider: sample.provider,
              externalMessageId: sample.externalMessageId,
            },
          },
          auditEvents: { create: { action: "TICKET_CREATED", actorType: "SYSTEM" } },
        },
      });

      const found = await tx.ticket.findUniqueOrThrow({
        where: { id: created.id },
        include: { messages: true, auditEvents: true },
      });
      check("ticket saved with subject and requester email",
        found.subject === sample.subject && found.requesterEmail === sample.requesterEmail);
      check("defaults: status OPEN, category GENERAL_QUESTION, version 1",
        found.status === "OPEN" && found.category === "GENERAL_QUESTION" && found.version === 1);
      check("one inbound message with provider id",
        found.messages.length === 1 && found.messages[0]?.direction === "INBOUND" &&
        found.messages[0]?.externalMessageId === sample.externalMessageId);
      check("one SYSTEM audit event", found.auditEvents.length === 1 && found.auditEvents[0]?.actorType === "SYSTEM");

      const followUp = await tx.ticket.create({
        data: { subject: "Re: " + sample.subject, requesterEmail: sample.requesterEmail, parentTicketId: created.id },
        include: { parentTicket: true },
      });
      check("follow-up ticket links to its parent", followUp.parentTicket?.id === created.id);

      const outbound = await tx.message.create({
        data: { ticketId: created.id, direction: "OUTBOUND", sender: "AI", body: "Draft reply" },
      });
      check("pending outbound message allowed without provider id", outbound.externalMessageId === null);

      // Rules enforced by the database. Each failed statement aborts a Postgres
      // transaction, so these checks run outside it, in step 3.
      throw new Rollback();
    })
    .catch((error) => {
      if (!(error instanceof Rollback)) throw error;
    });
  check("rolled back: no tickets left behind", (await prisma.ticket.count()) === ticketsBefore);

  console.log("\n2. A transaction that fails part-way leaves nothing behind");
  const failed = await rejects(() =>
    prisma.$transaction(async (tx) => {
      const t = await tx.ticket.create({ data: { subject: "[TEST] atomicity", requesterEmail: sample.requesterEmail } });
      await tx.auditEvent.create({ data: { ticketId: t.id, action: "TICKET_CREATED", actorType: "SYSTEM" } });
      // Breaks the CHECK constraint: inbound messages need a provider id.
      await tx.message.create({ data: { ticketId: t.id, direction: "INBOUND", sender: "CUSTOMER", body: "x" } });
    }),
  );
  check("transaction rejected", failed);
  check("no ticket, message or audit event saved",
    (await prisma.ticket.count()) === ticketsBefore &&
    (await prisma.ticket.count({ where: { subject: "[TEST] atomicity" } })) === 0);

  console.log("\n3. Database rules");
  // Each rule runs in its own transaction that is rolled back.
  const inTx = (fn: (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], id: number) => Promise<unknown>) =>
    prisma.$transaction(async (tx) => {
      const t = await tx.ticket.create({ data: { subject: "[TEST] rules", requesterEmail: sample.requesterEmail } });
      const rejected = await fn(tx, t.id).then(() => false, () => true);
      throw Object.assign(new Rollback(), { rejected });
    }).catch((e) => {
      if (e instanceof Rollback) return (e as Rollback & { rejected: boolean }).rejected;
      throw e;
    });

  check("deleting a ticket is refused", await inTx((tx, id) => tx.ticket.delete({ where: { id } })));
  check("SYSTEM audit event with a user is refused", await inTx(async (tx, id) => {
    const user = await tx.user.findFirstOrThrow();
    return tx.auditEvent.create({ data: { ticketId: id, action: "X", actorType: "SYSTEM", actorUserId: user.id } });
  }));
  check("duplicate provider + externalMessageId is refused", await inTx(async (tx, id) => {
    const data = { ticketId: id, direction: "INBOUND" as const, sender: "CUSTOMER" as const, body: "x", provider: "test", externalMessageId: "<dup@example.com>" };
    await tx.message.create({ data });
    return tx.message.create({ data });
  }));
  check("database still has the same number of tickets", (await prisma.ticket.count()) === ticketsBefore);

  console.log("\n4. Deleting users (deleteUserChecked), rolled back");
  const usersBefore = await prisma.user.count();
  await prisma
    .$transaction(async (tx) => {
      const blocked = async (fn: () => Promise<unknown>) => {
        try {
          await fn();
          return undefined;
        } catch (error) {
          if (error instanceof UserDeleteBlocked) return error.code;
          throw error;
        }
      };
      const admin = await tx.user.findFirstOrThrow({ where: { role: "ADMIN" }, orderBy: { createdAt: "asc" } });
      const agent = await tx.user.create({
        data: { id: `test-agent-${Date.now()}`, name: "Test Agent", email: `test-agent-${Date.now()}@example.test`, emailVerified: true },
      });

      check("deleting yourself is blocked (SELF_DELETE)", (await blocked(() => deleteUserChecked(tx, admin.id, admin.id))) === "SELF_DELETE");
      if ((await tx.user.count({ where: { role: "ADMIN" } })) === 1) {
        check("deleting the last admin is blocked (LAST_ADMIN)",
          (await blocked(() => deleteUserChecked(tx, agent.id, admin.id))) === "LAST_ADMIN");
      }

      const ticket = await tx.ticket.create({
        data: { subject: "[TEST] assigned", requesterEmail: sample.requesterEmail, assignedToId: agent.id },
      });
      check("agent with an open assigned ticket is blocked (HAS_ASSIGNED_TICKETS)",
        (await blocked(() => deleteUserChecked(tx, admin.id, agent.id))) === "HAS_ASSIGNED_TICKETS");

      // Give the agent some history, close the ticket, then delete the agent.
      await tx.ticket.update({ where: { id: ticket.id }, data: { status: "CLOSED" } });
      const message = await tx.message.create({
        data: { ticketId: ticket.id, direction: "OUTBOUND", sender: "AGENT", authorId: agent.id, body: "Reply" },
      });
      const event = await tx.auditEvent.create({
        data: { ticketId: ticket.id, action: "STATUS_CHANGED", details: { from: "OPEN", to: "CLOSED" }, actorType: "USER", actorUserId: agent.id },
      });
      await tx.session.create({
        data: { id: `test-session-${Date.now()}`, token: `test-token-${Date.now()}`, userId: agent.id, expiresAt: new Date(Date.now() + 3600_000) },
      });
      const deleted = await deleteUserChecked(tx, admin.id, agent.id);
      check("agent deleted and its session revoked", deleted?.revokedSessions === 1 &&
        (await tx.user.count({ where: { id: agent.id } })) === 0 && (await tx.session.count({ where: { userId: agent.id } })) === 0);
      const keptMessage = await tx.message.findUnique({ where: { id: message.id } });
      const keptEvent = await tx.auditEvent.findUnique({ where: { id: event.id } });
      check("ticket history kept: message and audit event remain, author/actor now null",
        keptMessage?.authorId === null && keptEvent?.actorUserId === null && keptEvent?.actorType === "USER");
      check("closed ticket's assignment cleared",
        (await tx.ticket.findUniqueOrThrow({ where: { id: ticket.id } })).assignedToId === null);
      throw new Rollback();
    })
    .catch((error) => {
      if (!(error instanceof Rollback)) throw error;
    });
  check("rolled back: users unchanged", (await prisma.user.count()) === usersBefore);

  const failures = results.filter(([, ok]) => !ok).length;
  console.log(failures === 0 ? "\nRESULT: PASS" : `\nRESULT: FAIL - ${failures} check(s) failed.`);
  if (failures > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error("\nRESULT: FAIL - ", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
