// Outbox worker logic: claim one PENDING item, send it through the mail provider, record the
// result. Used by src/worker.ts (npm run worker) and by the tests.
//
// Safety rules (see docs/outbox-recovery.md):
// - An item is marked SENDING, and committed, BEFORE the provider is called. If the worker
//   dies mid-send, the item stays SENDING; sweepStale later marks it UNKNOWN, never PENDING.
// - SENT only after the provider confirms; its message id is then saved on the message.
// - An exception or timeout means the outcome is unknown: UNKNOWN. Never resent automatically.
// - Only an explicit "not sent, try later" from the provider is retried (with backoff).
// - Every provider call carries the item's actionId as idempotency key.
import { errorFields, log, msSince } from "../log.js";
import type { MailProvider, SendResult } from "../mail/provider.js";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";

export const WORKER_DEFAULTS = {
  /** Total tries for retryable failures before the item becomes FAILED. */
  maxAttempts: 3,
  /** A SENDING item older than this is considered abandoned (worker crashed) → UNKNOWN. */
  leaseMs: 2 * 60_000,
  /** Give up waiting for the provider after this long → UNKNOWN. */
  sendTimeoutMs: 30_000,
  /** Backoff before retry n (1-based): 30 s, 60 s, 120 s, ... */
  retryDelayMs: (attempt: number) => 30_000 * 2 ** (attempt - 1),
};
export type WorkerOptions = Partial<typeof WORKER_DEFAULTS> & {
  workerId: string;
  /** Only these tickets' items (used by tests and targeted manual runs). */
  scope?: { ticketIds?: number[] };
  /** Only items due by this time (database clock). drain sets it to the start of the pass. */
  dueBy?: Date;
};

export type ProcessOutcome = "none" | "sent" | "failed" | "retry" | "unknown" | "lost-claim";

const STALE_ERROR = "The worker stopped while sending (crash or restart), so it's unknown whether the email went out. Check the provider, then retry or mark it as sent.";

type Claimed = { id: number; ticketId: number; messageId: number; toEmail: string; subject: string; actionId: string; attempts: number; body: string };

/** Atomically claims the next due PENDING item (SKIP LOCKED: parallel workers never share one). */
export async function claimNext(prisma: PrismaClient, opts: WorkerOptions): Promise<Claimed | null> {
  const ticketFilter = opts.scope?.ticketIds ? Prisma.sql`AND "ticketId" = ANY(${opts.scope.ticketIds}::int[])` : Prisma.empty;
  const due = opts.dueBy ? Prisma.sql`${opts.dueBy}` : Prisma.sql`now()`;
  const rows = await prisma.$queryRaw<{ id: number }[]>`
    UPDATE outbox SET status = 'SENDING', "claimedAt" = now(), "claimedBy" = ${opts.workerId},
           attempts = attempts + 1, "updatedAt" = now()
    WHERE id = (
      SELECT id FROM outbox
      WHERE status = 'PENDING' AND "nextAttemptAt" <= ${due} ${ticketFilter}
      ORDER BY "nextAttemptAt", id
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING id`;
  if (rows.length === 0) return null;
  const item = await prisma.outboxItem.findUniqueOrThrow({
    where: { id: rows[0].id },
    select: { id: true, ticketId: true, messageId: true, toEmail: true, subject: true, actionId: true, attempts: true, message: { select: { body: true } } },
  });
  return { ...item, body: item.message.body };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No answer from the mail provider within ${ms} ms.`)), ms);
    promise.then(
      (v) => (clearTimeout(timer), resolve(v)),
      (e) => (clearTimeout(timer), reject(e)),
    );
  });
}

/** Our own claim on an item: still ours, and SENDING (or UNKNOWN if a sweep got there first). */
const ours = (id: number, workerId: string) => ({ id, claimedBy: workerId, status: { in: ["SENDING", "UNKNOWN"] as ("SENDING" | "UNKNOWN")[] } });

/** Claims and processes one item. Returns what happened ("none" when nothing was due). */
export async function processNext(prisma: PrismaClient, provider: MailProvider, options: WorkerOptions): Promise<ProcessOutcome> {
  const opts = { ...WORKER_DEFAULTS, ...options };
  const item = await claimNext(prisma, opts);
  if (!item) return "none";
  const start = process.hrtime.bigint();
  const outcome = await sendClaimed(prisma, provider, opts, item).catch((error: unknown) => {
    log.error("outbox_send", { service: "worker", action: "outbox_send", outboxId: item.id, ticketId: item.ticketId, workerId: opts.workerId, durationMs: msSince(start), result: "error", ...errorFields(error) });
    throw error;
  });
  // Technical log: ids, attempt, timing and result. Never the recipient address or the body.
  log[outcome === "sent" ? "info" : "warn"]("outbox_send", {
    service: "worker", action: "outbox_send",
    outboxId: item.id,
    ticketId: item.ticketId,
    attempt: item.attempts,
    provider: provider.name,
    workerId: opts.workerId,
    durationMs: msSince(start),
    result: outcome,
  });
  return outcome;
}

async function sendClaimed(prisma: PrismaClient, provider: MailProvider, opts: typeof WORKER_DEFAULTS & WorkerOptions, item: Claimed): Promise<ProcessOutcome> {
  let result: SendResult;
  try {
    result = await withTimeout(provider.send({ to: item.toEmail, subject: item.subject, body: item.body, idempotencyKey: item.actionId }), opts.sendTimeoutMs);
  } catch (error) {
    await markUnknown(prisma, item, opts.workerId, error instanceof Error ? error.message : String(error));
    return "unknown";
  }

  if (result.status === "sent") {
    try {
      const done = await prisma.$transaction(async (tx) => {
        const { count } = await tx.outboxItem.updateMany({
          where: ours(item.id, opts.workerId),
          data: { status: "SENT", sentAt: new Date(), provider: provider.name, lastError: null, claimedAt: null },
        });
        if (count === 0) return false;
        await tx.message.update({ where: { id: item.messageId }, data: { provider: provider.name, externalMessageId: result.providerMessageId } });
        await tx.auditEvent.create({
          data: { ticketId: item.ticketId, action: "REPLY_SENT", actorType: "SYSTEM", details: { outboxId: item.id, provider: provider.name, providerMessageId: result.providerMessageId } },
        });
        return true;
      });
      return done ? "sent" : "lost-claim";
    } catch (error) {
      // The provider sent it but we couldn't record that (e.g. database down): don't lose the fact.
      await markUnknown(prisma, item, opts.workerId, `Sent by ${provider.name} as ${result.providerMessageId}, but saving that failed: ${error instanceof Error ? error.message : error}`);
      return "unknown";
    }
  }

  const retry = result.retryable && item.attempts < opts.maxAttempts;
  // nextAttemptAt uses the database clock (now()), the same clock claimNext compares with,
  // so a different clock on the worker's machine can't delay or hurry a retry.
  const count = retry
    ? await prisma.$executeRaw`
        UPDATE outbox SET status = 'PENDING', "lastError" = ${result.error}, "claimedAt" = NULL, "claimedBy" = NULL,
               "nextAttemptAt" = now() + make_interval(secs => ${opts.retryDelayMs(item.attempts) / 1000}), "updatedAt" = now()
        WHERE id = ${item.id} AND "claimedBy" = ${opts.workerId} AND status IN ('SENDING', 'UNKNOWN')`
    : (await prisma.outboxItem.updateMany({ where: ours(item.id, opts.workerId), data: { status: "FAILED", lastError: result.error, claimedAt: null } })).count;
  if (count === 0) return "lost-claim";
  await prisma.auditEvent.create({
    data: { ticketId: item.ticketId, action: retry ? "REPLY_SEND_RETRY" : "REPLY_SEND_FAILED", actorType: "SYSTEM", details: { outboxId: item.id, attempts: item.attempts, error: result.error } },
  });
  return retry ? "retry" : "failed";
}

async function markUnknown(prisma: PrismaClient, item: Claimed, workerId: string, error: string) {
  const { count } = await prisma.outboxItem.updateMany({ where: ours(item.id, workerId), data: { status: "UNKNOWN", lastError: error, claimedAt: null } });
  if (count > 0) {
    await prisma.auditEvent.create({ data: { ticketId: item.ticketId, action: "REPLY_SEND_UNKNOWN", actorType: "SYSTEM", details: { outboxId: item.id, error } } });
  }
}

/**
 * Marks SENDING items whose claim is older than `leaseMs` as UNKNOWN: their worker stopped
 * mid-send, so they may or may not have gone out. They are never put back to PENDING.
 */
export async function sweepStale(prisma: PrismaClient, options: Pick<WorkerOptions, "leaseMs" | "scope"> = {}) {
  const leaseMs = options.leaseMs ?? WORKER_DEFAULTS.leaseMs;
  const ticketFilter = options.scope?.ticketIds ? Prisma.sql`AND "ticketId" = ANY(${options.scope.ticketIds}::int[])` : Prisma.empty;
  const stale = await prisma.$queryRaw<{ id: number; ticketId: number }[]>`
    UPDATE outbox SET status = 'UNKNOWN', "lastError" = ${STALE_ERROR}, "claimedAt" = NULL, "updatedAt" = now()
    WHERE status = 'SENDING' AND "claimedAt" < now() - make_interval(secs => ${leaseMs / 1000}) ${ticketFilter}
    RETURNING id, "ticketId"`;
  if (stale.length > 0) {
    log.warn("outbox_sweep", { service: "worker", action: "outbox_sweep", result: "stale_to_unknown", count: stale.length, outboxIds: stale.map((x) => x.id), leaseMs });
    await prisma.auditEvent.createMany({
      data: stale.map((s) => ({ ticketId: s.ticketId, action: "REPLY_SEND_UNKNOWN", actorType: "SYSTEM" as const, details: { outboxId: s.id, error: STALE_ERROR } })),
    });
  }
  return stale.length;
}

/**
 * Sweeps, then processes the items that were due when the pass started (database clock),
 * until none is left (or `limit` is reached). An item retried during the pass waits for a
 * later pass, so one pass never sends the same item twice.
 */
export async function drain(prisma: PrismaClient, provider: MailProvider, options: WorkerOptions & { limit?: number }) {
  const swept = await sweepStale(prisma, options);
  const [{ now: dueBy }] = await prisma.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
  const counts: Record<ProcessOutcome, number> = { none: 0, sent: 0, failed: 0, retry: 0, unknown: 0, "lost-claim": 0 };
  for (let i = 0; i < (options.limit ?? Infinity); i++) {
    const outcome = await processNext(prisma, provider, { ...options, dueBy });
    if (outcome === "none") break;
    counts[outcome]++;
  }
  return { swept, ...counts };
}
