// Simulates receiving one inbound email: reads a fixture file and passes it to
// receiveInboundMessage. Running it again with the same file creates nothing new.
// Run with: npm run demo:inbox                  (uses fixtures/inbound/course-login.json)
//           npm run demo:inbox -- <file.json>   (another file in fixtures/inbound, e.g.
//                                                replies/reply-same-sender.json)
// Note: tickets can't be deleted, so whatever this creates stays in that database.
import "../env.js";
import { prisma } from "../db.js";
import { loadInboundFixture, ticketCounts } from "../demo-data.js";
import { receiveInboundMessage } from "../inbound.js";

async function main() {
  const file = process.argv[2] ?? "course-login.json";
  const email = await loadInboundFixture(file);
  const { ticketId, outcome, parentTicketId } = await receiveInboundMessage(prisma, email);
  const id = `${email.provider}/${email.messageId}`;
  console.log(
    {
      CREATED: `Created ticket #${ticketId} from ${id}.`,
      THREADED: `${id} is a reply: added to ticket #${ticketId} (status unchanged).`,
      FOLLOW_UP: `${id} replies to closed ticket #${parentTicketId}: created follow-up ticket #${ticketId}.`,
      DUPLICATE: `Already received ${id}: it is on ticket #${ticketId}, nothing created.`,
    }[outcome],
  );
  const messages = await prisma.message.count({ where: { provider: email.provider, externalMessageId: email.messageId } });
  const counts = await ticketCounts(prisma);
  console.log(`Messages with this id: ${messages}. Tickets: ${counts.total} (${counts.open} open, ${counts.resolved} resolved, ${counts.closed} closed).`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
