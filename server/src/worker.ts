// The outbox worker, a separate process from the API: npm run worker (or worker:test).
// Sends PENDING outbox items through the provider chosen by MAIL_MODE (only "mock" exists, which
// sends nothing). Flags: --once drains the queue and exits.
// Optional health check: GET http://localhost:$WORKER_PORT/health when WORKER_PORT is set.
// Stop with Ctrl+C: it finishes the item in hand and stops claiming new ones.
import { createServer } from "node:http";
import os from "node:os";
import { isTestEnv } from "./env.js";
import { prisma } from "./db.js";
import { errorFields, log, setLogService } from "./log.js";
import { mailProviderFromEnv } from "./mail/provider.js";
import { drain, sweepStale, WORKER_DEFAULTS } from "./outbox/worker.js";

const POLL_MS = Number(process.env.WORKER_POLL_MS ?? 2000);
const once = process.argv.includes("--once");
const workerId = `${os.hostname()}-${process.pid}-${Math.random().toString(36).slice(2, 6)}`;

setLogService("worker");

async function main() {
  const provider = mailProviderFromEnv(); // throws unless MAIL_MODE=mock
  const db = (await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`)[0].db;
  log.info("worker_start", { workerId, mailMode: provider.name, database: db, testMode: isTestEnv, mode: once ? "once" : "poll", pollMs: POLL_MS });

  let stopping = false;
  let lastPollAt: Date | null = null;
  const totals = { sent: 0, failed: 0, retry: 0, unknown: 0, swept: 0 };
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (stopping) process.exit(1);
      stopping = true;
      log.info("worker_stopping", { workerId, signal });
    });
  }

  const port = process.env.WORKER_PORT ? Number(process.env.WORKER_PORT) : undefined;
  const health = port && !once
    ? createServer((req, res) => {
        const ok = req.url === "/health";
        res.writeHead(ok ? 200 : 404, { "Content-Type": "application/json" });
        res.end(JSON.stringify(ok ? { status: "ok", workerId, mailMode: provider.name, lastPollAt, totals } : { error: "Not found." }));
      }).listen(port, () => log.info("worker_health_listening", { workerId, port }))
    : undefined;

  log.info("worker_start_sweep", { workerId, staleToUnknown: await sweepStale(prisma), leaseMs: WORKER_DEFAULTS.leaseMs });
  do {
    lastPollAt = new Date();
    const result = await drain(prisma, provider, { workerId });
    for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += result[key];
    if (result.sent + result.failed + result.retry + result.unknown + result.swept > 0) {
      log.info("worker_pass", { workerId, sent: result.sent, failed: result.failed, retry: result.retry, unknown: result.unknown, staleToUnknown: result.swept });
    }
    if (!once && !stopping) await new Promise((r) => setTimeout(r, POLL_MS));
  } while (!once && !stopping);

  health?.close();
  log.info("worker_stop", { workerId, totals });
}

main()
  .catch((error) => {
    log.error("worker_failed", { workerId, ...errorFields(error) });
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
