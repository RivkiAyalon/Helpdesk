// Adds the demo tickets from fixtures/inbound that are missing. Never resets or changes
// tickets that already exist, so it is safe to run at any time.
// Run with: npm run demo:seed  (from the repo root or the server folder)
import "../env.js";
import { prisma } from "../db.js";
import { seedDemoData, ticketCounts } from "../demo-data.js";
import { seedKnowledgeBase } from "../kb.js";

async function main() {
  for (const kb of await seedKnowledgeBase(prisma)) {
    console.log(`${kb.created ? "Inserted" : "Exists  "}  ${kb.key.padEnd(20)} v${kb.version}`);
  }
  const results = await seedDemoData(prisma);
  for (const r of results) {
    console.log(`${r.created ? "Inserted" : "Exists  "}  ${r.messageId.padEnd(20)} ticket #${r.ticketId}`);
  }
  const inserted = results.filter((r) => r.created).length;
  const counts = await ticketCounts(prisma);
  console.log(`\n${inserted} inserted, ${results.length - inserted} already present.`);
  console.log(`Tickets: ${counts.total} total, ${counts.open} open, ${counts.resolved} resolved, ${counts.closed} closed.`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
