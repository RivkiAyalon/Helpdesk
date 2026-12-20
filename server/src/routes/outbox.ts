// Admin view of the outbox and the two recovery actions (requireAuth + requireAdmin).
// See docs/outbox-recovery.md for when to use which.
import { Router, type Request, type Response } from "express";
import { prisma } from "../db.js";
import type { OutboxStatus, Prisma } from "../generated/prisma/client.js";
import { requireAdmin, requireAuth } from "../middleware/auth.js";

const STATUSES: readonly OutboxStatus[] = ["PENDING", "SENDING", "SENT", "FAILED", "UNKNOWN"];
const RECOVERABLE: readonly OutboxStatus[] = ["FAILED", "UNKNOWN"];
const PROVIDER_ID_PATTERN = /^[A-Za-z0-9._@<>:+=-]{3,200}$/;

class OutboxError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const itemSelect = {
  id: true,
  status: true,
  toEmail: true,
  subject: true,
  attempts: true,
  lastError: true,
  provider: true,
  nextAttemptAt: true,
  claimedAt: true,
  sentAt: true,
  createdAt: true,
  updatedAt: true,
  ticket: { select: { id: true, subject: true, status: true } },
  message: { select: { id: true, body: true, externalMessageId: true, author: { select: { id: true, name: true } } } },
} satisfies Prisma.OutboxItemSelect;

const handle = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response) => {
  try {
    await fn(req, res);
  } catch (error) {
    if (error instanceof OutboxError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    throw error;
  }
};

function itemId(raw: unknown) {
  if (typeof raw !== "string" || !/^\d+$/.test(raw) || Number(raw) > 2147483647) throw new OutboxError(400, "INVALID_INPUT", "Outbox id must be a number.");
  return Number(raw);
}

/** Body with exactly these keys, and an `expectedStatus` the item must still have. */
function readAction(req: Request, allowed: string[]) {
  const body: unknown = req.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new OutboxError(400, "INVALID_INPUT", "Send a JSON object.");
  const extra = Object.keys(body).filter((k) => !allowed.includes(k));
  if (extra.length > 0) throw new OutboxError(400, "INVALID_INPUT", `Unknown field(s): ${extra.join(", ")}.`);
  const expected = (body as Record<string, unknown>).expectedStatus;
  if (!RECOVERABLE.includes(expected as OutboxStatus)) throw new OutboxError(400, "INVALID_INPUT", '"expectedStatus" must be FAILED or UNKNOWN (the status you saw).');
  return { ...(body as Record<string, unknown>), expectedStatus: expected as "FAILED" | "UNKNOWN" } as Record<string, unknown> & { expectedStatus: "FAILED" | "UNKNOWN" };
}

export const outboxRouter = Router();
outboxRouter.use(requireAuth, requireAdmin);

/** GET /api/outbox?status=FAILED,UNKNOWN (default: the items that need a person). */
outboxRouter.get(
  "/",
  handle(async (req, res) => {
    const raw = typeof req.query.status === "string" && req.query.status ? req.query.status.split(",") : [...RECOVERABLE];
    if (!raw.every((s) => STATUSES.includes(s as OutboxStatus))) throw new OutboxError(400, "INVALID_INPUT", `"status" must be a comma-separated list of ${STATUSES.join(", ")}.`);
    const statuses = raw as OutboxStatus[];
    const [items, counts] = await Promise.all([
      prisma.outboxItem.findMany({ where: { status: { in: statuses } }, select: itemSelect, orderBy: [{ updatedAt: "desc" }, { id: "desc" }], take: 200 }),
      prisma.outboxItem.groupBy({ by: ["status"], orderBy: { status: "asc" }, _count: { _all: true } }),
    ]);
    const byStatus = Object.fromEntries(STATUSES.map((s) => [s, (counts.find((c) => c.status === s)?._count as { _all?: number } | undefined)?._all ?? 0]));
    res.json({ items, counts: byStatus });
  }),
);

/**
 * POST /api/outbox/:id/retry { expectedStatus } → back to PENDING, so the worker sends it again.
 * For UNKNOWN items the email may already have been delivered: check the provider first. The
 * provider call reuses the same idempotency key, which stops a duplicate on providers that
 * honour it (the mock does).
 */
outboxRouter.post(
  "/:id/retry",
  handle(async (req, res) => {
    const id = itemId(req.params.id);
    const { expectedStatus } = readAction(req, ["expectedStatus"]);
    const item = await prisma.outboxItem.findUnique({ where: { id }, select: { ticketId: true, lastError: true } });
    if (!item) throw new OutboxError(404, "NOT_FOUND", "Outbox item not found.");
    await prisma.$transaction(async (tx) => {
      // Due now by the database clock (the one the worker compares with).
      const count = await tx.$executeRaw`
        UPDATE outbox SET status = 'PENDING', attempts = 0, "nextAttemptAt" = now(), "claimedAt" = NULL,
               "claimedBy" = NULL, "lastError" = NULL, "updatedAt" = now()
        WHERE id = ${id} AND status = ${expectedStatus}::"OutboxStatus"`;
      if (count === 0) throw new OutboxError(409, "STATUS_CHANGED", "The item's status changed. Reload the list.");
      await tx.auditEvent.create({
        data: { ticketId: item.ticketId, action: "REPLY_RESEND_REQUESTED", actorType: "USER", actorUserId: req.user!.id, details: { outboxId: id, previousStatus: expectedStatus, previousError: item.lastError } },
      });
    });
    res.json({ item: await prisma.outboxItem.findUniqueOrThrow({ where: { id }, select: itemSelect }) });
  }),
);

/**
 * POST /api/outbox/:id/mark-sent { expectedStatus, providerMessageId }: the admin found the
 * email at the provider. Records it as SENT with that id, without sending anything.
 */
outboxRouter.post(
  "/:id/mark-sent",
  handle(async (req, res) => {
    const id = itemId(req.params.id);
    const { expectedStatus, providerMessageId } = readAction(req, ["expectedStatus", "providerMessageId"]);
    if (typeof providerMessageId !== "string" || !PROVIDER_ID_PATTERN.test(providerMessageId.trim())) {
      throw new OutboxError(400, "INVALID_INPUT", '"providerMessageId" must be the id shown by the mail provider (3-200 characters).');
    }
    const externalId = providerMessageId.trim();
    const item = await prisma.outboxItem.findUnique({ where: { id }, select: { ticketId: true, messageId: true, provider: true } });
    if (!item) throw new OutboxError(404, "NOT_FOUND", "Outbox item not found.");
    const provider = item.provider ?? process.env.MAIL_MODE ?? "manual";
    try {
      await prisma.$transaction(async (tx) => {
        const { count } = await tx.outboxItem.updateMany({
          where: { id, status: expectedStatus },
          data: { status: "SENT", sentAt: new Date(), provider, lastError: null, claimedAt: null },
        });
        if (count === 0) throw new OutboxError(409, "STATUS_CHANGED", "The item's status changed. Reload the list.");
        await tx.message.update({ where: { id: item.messageId }, data: { provider, externalMessageId: externalId } });
        await tx.auditEvent.create({
          data: { ticketId: item.ticketId, action: "REPLY_MARKED_SENT", actorType: "USER", actorUserId: req.user!.id, details: { outboxId: id, provider, providerMessageId: externalId, previousStatus: expectedStatus } },
        });
      });
    } catch (error) {
      if ((error as { code?: unknown })?.code === "P2002") throw new OutboxError(409, "PROVIDER_ID_TAKEN", "Another message already has this provider id.");
      throw error;
    }
    res.json({ item: await prisma.outboxItem.findUniqueOrThrow({ where: { id }, select: itemSelect }) });
  }),
);
