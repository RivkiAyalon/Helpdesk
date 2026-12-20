// Draft replies for a ticket, mounted at /api/tickets/:ticketId/drafts (requireAuth: agents
// and admins). The recipient is never taken from the client: preview and approval read it
// from the ticket's requester. Approving turns a draft into an OUTBOUND message plus one
// outbox item, in one transaction, idempotently per client action id.
import { createHash } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { prisma } from "../db.js";
import type { Prisma } from "../generated/prisma/client.js";
import { log, msSince } from "../log.js";
import { requireAuth } from "../middleware/auth.js";

export const MAX_DRAFT_LENGTH = 20_000;
const ACTION_ID_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;

/** Ends a request with an HTTP error and a stable code for clients. */
class DraftError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const draftSelect = {
  id: true,
  ticketId: true,
  body: true,
  status: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  approvedAt: true,
  messageId: true,
  author: { select: { id: true, name: true } },
  approvedBy: { select: { id: true, name: true } },
} satisfies Prisma.DraftSelect;

const outboxSelect = { id: true, status: true, toEmail: true, subject: true, actionId: true, createdAt: true } satisfies Prisma.OutboxItemSelect;

/** "Re: <subject>", without stacking another "Re:". */
export function replySubject(subject: string) {
  return /^re:/i.test(subject.trim()) ? subject.trim() : `Re: ${subject.trim()}`;
}

/** What an approval commits to; the same action id must always mean the same content. */
function requestHash(ticketId: number, draftId: number, body: string) {
  return createHash("sha256").update(JSON.stringify({ ticketId, draftId, body })).digest("hex");
}

/** A route parameter (typed loosely with mergeParams) as a positive int; 400 otherwise. */
function intParam(value: unknown, name: string) {
  if (typeof value !== "string" || !/^\d+$/.test(value) || Number(value) > 2147483647) {
    throw new DraftError(400, "INVALID_INPUT", `${name} must be a number.`);
  }
  return Number(value);
}

/** Reads a JSON body with only `allowed` keys (so e.g. a "to" or "recipient" field is rejected). */
function readBody(req: Request, allowed: string[]) {
  const body: unknown = req.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new DraftError(400, "INVALID_INPUT", "Send a JSON object.");
  const extra = Object.keys(body).filter((k) => !allowed.includes(k));
  if (extra.length > 0) throw new DraftError(400, "INVALID_INPUT", `Unknown field(s): ${extra.join(", ")}.`);
  return body as Record<string, unknown>;
}

function draftText(value: unknown) {
  if (typeof value !== "string" || !value.trim()) throw new DraftError(400, "INVALID_INPUT", '"body" must be a non-empty string.');
  if (value.length > MAX_DRAFT_LENGTH) throw new DraftError(400, "INVALID_INPUT", `"body" must be at most ${MAX_DRAFT_LENGTH} characters.`);
  return value;
}

async function openTicket(db: Prisma.TransactionClient | typeof prisma, ticketId: number) {
  const ticket = await db.ticket.findUnique({ where: { id: ticketId }, select: { id: true, status: true, subject: true, requesterEmail: true } });
  if (!ticket) throw new DraftError(404, "NOT_FOUND", "Ticket not found.");
  if (ticket.status === "CLOSED") throw new DraftError(400, "TICKET_CLOSED", "The ticket is closed; it can't get new replies.");
  return ticket;
}

/** Wraps a handler: DraftError → JSON error; anything else goes to the app's error handler. */
/**
 * Wraps a handler: DraftError → JSON error; anything else goes to the app's error handler.
 * Logs one technical line per action (ids, duration, result code; never the draft text).
 * A handler can set res.locals.logResult (e.g. "replayed") to refine "ok".
 */
const handle = (action: string, fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response) => {
  const start = process.hrtime.bigint();
  const done = (result: string) =>
    log[result.startsWith("ok") || result === "created" || result === "replayed" ? "info" : "warn"]("draft_action", {
      requestId: req.requestId,
      ticketId: Number(req.params.ticketId) || undefined,
      draftId: Number(req.params.draftId) || (typeof res.locals.logDraftId === "number" ? res.locals.logDraftId : undefined),
      userId: req.user?.id,
      action,
      durationMs: msSince(start),
      result,
    });
  try {
    await fn(req, res);
    done(typeof res.locals.logResult === "string" ? res.locals.logResult : "ok");
  } catch (error) {
    if (error instanceof DraftError) {
      done(error.code);
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    done("error");
    throw error;
  }
};

export const draftsRouter = Router({ mergeParams: true });
draftsRouter.use(requireAuth);

/** GET: all drafts of the ticket (drafts and approved ones), newest first. */
draftsRouter.get(
  "/",
  handle("draft_list", async (req, res) => {
    const ticketId = intParam(req.params.ticketId, "Ticket id");
    if (!(await prisma.ticket.findUnique({ where: { id: ticketId }, select: { id: true } }))) {
      throw new DraftError(404, "NOT_FOUND", "Ticket not found.");
    }
    const drafts = await prisma.draft.findMany({ where: { ticketId }, select: draftSelect, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
    res.json({ drafts });
  }),
);

/** POST { body }: save a new draft. The ticket must not be closed. */
draftsRouter.post(
  "/",
  handle("draft_create", async (req, res) => {
    const ticketId = intParam(req.params.ticketId, "Ticket id");
    const body = draftText(readBody(req, ["body"]).body);
    await openTicket(prisma, ticketId);
    const draft = await prisma.draft.create({ data: { ticketId, body, authorId: req.user!.id }, select: draftSelect });
    res.locals.logDraftId = draft.id;
    res.status(201).json({ draft });
  }),
);

/** PATCH { body, version }: edit a draft that isn't approved yet (409 if someone saved first). */
draftsRouter.patch(
  "/:draftId",
  handle("draft_update", async (req, res) => {
    const ticketId = intParam(req.params.ticketId, "Ticket id");
    const draftId = intParam(req.params.draftId, "Draft id");
    const input = readBody(req, ["body", "version"]);
    const body = draftText(input.body);
    if (!Number.isInteger(input.version) || (input.version as number) < 1) {
      throw new DraftError(400, "INVALID_INPUT", '"version" must be a whole number of at least 1.');
    }
    await openTicket(prisma, ticketId);
    const draft = await prisma.draft.findFirst({ where: { id: draftId, ticketId }, select: { status: true, version: true } });
    if (!draft) throw new DraftError(404, "NOT_FOUND", "Draft not found.");
    if (draft.status === "APPROVED") throw new DraftError(409, "DRAFT_APPROVED", "The draft was already approved and can't be edited.");
    const { count } = await prisma.draft.updateMany({
      where: { id: draftId, ticketId, status: "DRAFT", version: input.version as number },
      data: { body, version: { increment: 1 } },
    });
    if (count === 0) throw new DraftError(409, "STALE_VERSION", "The draft was changed by someone else. Reload it and try again.");
    res.json({ draft: await prisma.draft.findUniqueOrThrow({ where: { id: draftId }, select: draftSelect }) });
  }),
);

/** GET .../preview: the email as it would be sent; recipient and subject come from the ticket. */
draftsRouter.get(
  "/:draftId/preview",
  handle("draft_preview", async (req, res) => {
    const ticketId = intParam(req.params.ticketId, "Ticket id");
    const draftId = intParam(req.params.draftId, "Draft id");
    const draft = await prisma.draft.findFirst({ where: { id: draftId, ticketId }, select: draftSelect });
    if (!draft) throw new DraftError(404, "NOT_FOUND", "Draft not found.");
    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId }, select: { subject: true, requesterEmail: true, requesterName: true } });
    res.json({
      preview: { to: ticket.requesterEmail, toName: ticket.requesterName, subject: replySubject(ticket.subject), body: draft.body },
      draft,
    });
  }),
);

/** The earlier result of `actionId`, or null if unused. Throws if it was used for other content. */
async function previousApproval(actionId: string, hash: string) {
  const item = await prisma.outboxItem.findUnique({
    where: { actionId },
    select: { ...outboxSelect, requestHash: true, message: { select: { id: true, direction: true, sender: true, body: true, createdAt: true, draft: { select: draftSelect } } } },
  });
  if (!item) return null;
  if (item.requestHash !== hash) {
    throw new DraftError(409, "ACTION_ID_REUSED", "This action id was already used to approve different content.");
  }
  const { requestHash: _hash, message, ...outbox } = item;
  const { draft, ...messageFields } = message;
  return { draft, message: messageFields, outbox };
}

/**
 * POST .../approve { actionId, body }: `body` is the text the agent previewed. In one
 * transaction: OUTBOUND message, draft → APPROVED, one PENDING outbox item addressed to the
 * ticket's requester, and a USER "REPLY_APPROVED" audit event. 201 the first time.
 * Repeating the same actionId with the same content returns the same result (200, replayed)
 * and creates nothing; the same actionId with different content is rejected (409).
 */
draftsRouter.post(
  "/:draftId/approve",
  handle("draft_approve", async (req, res) => {
    const ticketId = intParam(req.params.ticketId, "Ticket id");
    const draftId = intParam(req.params.draftId, "Draft id");
    const input = readBody(req, ["actionId", "body"]);
    if (typeof input.actionId !== "string" || !ACTION_ID_PATTERN.test(input.actionId)) {
      throw new DraftError(400, "INVALID_INPUT", '"actionId" must be 8-100 letters, digits, "-" or "_" (e.g. a UUID).');
    }
    const actionId = input.actionId;
    const body = draftText(input.body);
    const hash = requestHash(ticketId, draftId, body);
    const userId = req.user!.id;

    const earlier = await previousApproval(actionId, hash);
    if (earlier) {
      res.locals.logResult = "replayed";
      res.status(200).json({ ...earlier, replayed: true });
      return;
    }

    try {
      const result = await prisma.$transaction(async (tx) => {
        const ticket = await openTicket(tx, ticketId);
        const draft = await tx.draft.findFirst({ where: { id: draftId, ticketId }, select: { status: true, body: true, version: true } });
        if (!draft) throw new DraftError(404, "NOT_FOUND", "Draft not found.");
        if (draft.status === "APPROVED") throw new DraftError(409, "ALREADY_APPROVED", "The draft was already approved.");
        if (draft.body !== body) throw new DraftError(409, "DRAFT_CHANGED", "The draft changed after it was previewed. Preview it again before approving.");

        const message = await tx.message.create({
          data: { ticketId, direction: "OUTBOUND", sender: "AGENT", authorId: userId, body },
          select: { id: true, direction: true, sender: true, body: true, createdAt: true },
        });
        // Only one approval can win: the row update waits for any concurrent one and then
        // finds the draft no longer in DRAFT (or at another version).
        const { count } = await tx.draft.updateMany({
          where: { id: draftId, status: "DRAFT", version: draft.version },
          data: { status: "APPROVED", approvedById: userId, approvedAt: new Date(), messageId: message.id },
        });
        if (count === 0) throw new DraftError(409, "ALREADY_APPROVED", "The draft was approved or changed by someone else.");
        const outbox = await tx.outboxItem.create({
          data: { messageId: message.id, ticketId, toEmail: ticket.requesterEmail, subject: replySubject(ticket.subject), actionId, requestHash: hash },
          select: outboxSelect,
        });
        await tx.auditEvent.create({
          data: { ticketId, action: "REPLY_APPROVED", details: { draftId, outboxId: outbox.id }, actorType: "USER", actorUserId: userId },
        });
        await tx.ticket.update({ where: { id: ticketId }, data: { updatedAt: new Date() } });
        return { message, outbox, draft: await tx.draft.findUniqueOrThrow({ where: { id: draftId }, select: draftSelect }) };
      });
      res.locals.logResult = "created";
      res.status(201).json({ ...result, replayed: false });
    } catch (error) {
      // A concurrent request with the same action id may have won (unique actionId, or the
      // draft already approved by it). If it committed the same content, this is a replay.
      const winner = await previousApproval(actionId, hash);
      if (winner) {
        res.locals.logResult = "replayed";
        res.status(200).json({ ...winner, replayed: true });
        return;
      }
      throw error;
    }
  }),
);
