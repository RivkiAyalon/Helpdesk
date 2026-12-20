// The outbox worker, a separate process from the API: npm run worker (or worker:test).
// Sends PENDING outbox items through the provider chosen by MAIL_MODE (only "mock" exists, which
// sends nothing). Flags: --once drains the queue and exits.
// Optional health check: GET http://localhost:$WORKER_PORT/health when WORKER_PORT is set.
// Stop with Ctrl+C: it finishes the item in hand and stops claiming new ones.
import { createServer } from "node:http";
import os from "node:os";
import { isTestEnv } from "./env.js";
import { prisma } from "./db.js";
import { mailProviderFromEnv } from "./mail/provider.js";
import { drain, sweepStale, WORKER_DEFAULTS } from "./outbox/worker.js";

const POLL_MS = Number(process.env.WORKER_POLL_MS ?? 2000);
const once = process.argv.includes("--once");
const workerId = `${os.hostname()}-${process.pid}-${Math.random().toString(36).slice(2, 6)}`;

async function main() {
  const provider = mailProviderFromEnv(); // throws unless MAIL_MODE=mock
  const db = (await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`)[0].db;
  console.log(`Outbox worker ${workerId}: MAIL_MODE=${provider.name}, database ${db}${isTestEnv ? " (TEST)" : ""}, ${once ? "once" : `polling every ${POLL_MS} ms`}.`);

  let stopping = false;
  let lastPollAt: Date | null = null;
  const totals = { sent: 0, failed: 0, retry: 0, unknown: 0, swept: 0 };
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (stopping) process.exit(1);
      stopping = true;
      console.log("Stopping after the current item…");
    });
  }

  const port = process.env.WORKER_PORT ? Number(process.env.WORKER_PORT) : undefined;
  const health = port && !once
    ? createServer((req, res) => {
        const ok = req.url === "/health";
        res.writeHead(ok ? 200 : 404, { "Content-Type": "application/json" });
        res.end(JSON.stringify(ok ? { status: "ok", workerId, mailMode: provider.name, lastPollAt, totals } : { error: "Not found." }));
      }).listen(port, () => console.log(`Health check on http://localhost:${port}/health`))
    : undefined;

  console.log(`Swept at start: ${await sweepStale(prisma)} stale SENDING item(s) marked UNKNOWN (lease ${WORKER_DEFAULTS.leaseMs / 1000} s).`);
  do {
    lastPollAt = new Date();
    const result = await drain(prisma, provider, { workerId });
    for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += result[key];
    if (result.sent + result.failed + result.retry + result.unknown + result.swept > 0) {
      console.log(`sent ${result.sent}, failed ${result.failed}, retry later ${result.retry}, unknown ${result.unknown}, stale→unknown ${result.swept}`);
    }
    if (!once && !stopping) await new Promise((r) => setTimeout(r, POLL_MS));
  } while (!once && !stopping);

  health?.close();
  console.log(`Worker stopped. Totals: ${JSON.stringify(totals)}`);
}

main()
  .catch((error) => {
    console.error(`Worker stopped: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
