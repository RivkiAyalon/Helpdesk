// Test-database only: receives one inbound email from a JSON file and prints the result as JSON.
// Used by the Playwright browser test (e2e/). Run with:
//   npx tsx --env-file=.env.test src/scripts/e2e-inbox.ts <path/to/email.json>
// It refuses to run unless test mode is on; env.ts then also refuses any database that isn't
// a separate "_test" database. Tickets can't be deleted, so what it creates stays there.
import { readFile } from "node:fs/promises";
import { isTestEnv } from "../env.js";
import { prisma } from "../db.js";
import { parseInboundMessage, receiveInboundMessage } from "../inbound.js";

async function main() {
  if (!isTestEnv) throw new Error("e2e-inbox only runs against the test database (HELPDESK_ENV=test).");
  const file = process.argv[2];
  if (!file) throw new Error("Usage: e2e-inbox.ts <email.json>");
  const email = parseInboundMessage(JSON.parse(await readFile(file, "utf8")));
  const result = await receiveInboundMessage(prisma, email);
  const messagesWithId = await prisma.message.count({ where: { provider: email.provider, externalMessageId: email.messageId } });
  const database = (await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`)[0].db;
  process.stdout.write(`E2E_RESULT ${JSON.stringify({ ...result, messagesWithId, database })}\n`);
}

main()
  .catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
