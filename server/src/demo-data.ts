import { readFile } from "node:fs/promises";
import path from "node:path";
import type { PrismaClient, TicketCategory, TicketStatus } from "./generated/prisma/client.js";
import { parseInboundMessage, receiveInboundMessage, type InboundMessageConfig } from "./inbound.js";

/** Folder with demo inbound emails (server/fixtures/inbound). */
export const FIXTURES_DIR = path.resolve(import.meta.dirname, "../fixtures/inbound");

/** Reads and checks one fixture email file. */
export async function loadInboundFixture(file: string): Promise<InboundMessageConfig> {
  const fullPath = path.resolve(FIXTURES_DIR, file);
  return parseInboundMessage(JSON.parse(await readFile(fullPath, "utf8")));
}

/** The demo tickets and the state each one starts in. */
export const DEMO_TICKETS: { file: string; status: TicketStatus; category: TicketCategory }[] = [
  { file: "course-login.json", status: "OPEN", category: "GENERAL_QUESTION" },
  { file: "course-refund.json", status: "RESOLVED", category: "REFUND_REQUEST" },
  { file: "course-question.json", status: "OPEN", category: "GENERAL_QUESTION" },
];

/**
 * Inserts the demo tickets that are missing, each through receiveInboundMessage (one
 * transaction per ticket). Tickets that already exist (same provider + messageId) are
 * left exactly as they are, so changes made in the app are never reset.
 */
export async function seedDemoData(prisma: PrismaClient) {
  const results: { messageId: string; ticketId: number; created: boolean }[] = [];
  for (const demo of DEMO_TICKETS) {
    const email = await loadInboundFixture(demo.file);
    const result = await receiveInboundMessage(prisma, {
      ...email,
      initialStatus: demo.status,
      initialCategory: demo.category,
    });
    results.push({ messageId: email.messageId, ...result });
  }
  return results;
}

/** Number of tickets per status, for script output. */
export async function ticketCounts(prisma: PrismaClient) {
  const rows = await prisma.ticket.groupBy({ by: ["status"], _count: { _all: true } });
  const count = (status: TicketStatus) => rows.find((r) => r.status === status)?._count._all ?? 0;
  return { open: count("OPEN"), resolved: count("RESOLVED"), closed: count("CLOSED"), total: await prisma.ticket.count() };
}
