// Simulates receiving one inbound email: reads a fixture file and passes it to
// receiveInboundMessage. Running it again with the same file creates nothing new.
// Run with: npm run demo:inbox                  (uses fixtures/inbound/course-login.json)
//           npm run demo:inbox -- <file.json>   (another file in fixtures/inbound)
import "dotenv/config";
import { prisma } from "../db.js";
import { loadInboundFixture, ticketCounts } from "../demo-data.js";
import { receiveInboundMessage } from "../inbound.js";

async function main() {
  const file = process.argv[2] ?? "course-login.json";
  const email = await loadInboundFixture(file);
  const { ticketId, created } = await receiveInboundMessage(prisma, email);

  console.log(
    created
      ? `Created ticket #${ticketId} from ${email.provider}/${email.messageId}.`
      : `Already received ${email.provider}/${email.messageId}: existing ticket #${ticketId}, nothing created.`,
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
