import { Router, type Request } from "express";
import { prisma } from "../db.js";
import type { Prisma, TicketCategory, TicketStatus } from "../generated/prisma/client.js";
import { log, msSince } from "../log.js";
import { requireAuth } from "../middleware/auth.js";

const STATUSES: readonly TicketStatus[] = ["OPEN", "RESOLVED", "CLOSED"];
const CATEGORIES: readonly TicketCategory[] = ["GENERAL_QUESTION", "TECHNICAL_QUESTION", "REFUND_REQUEST"];
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 50;
const MAX_SEARCH_LENGTH = 200;
const RECENT_OPEN_LIMIT = 5;

class BadRequest extends Error {}

/** One query parameter as a string; repeated parameters (?a=1&a=2) are rejected. */
function param(req: Request, name: string): string | undefined {
  const value = req.query[name];
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string") throw new BadRequest(`"${name}" must be given once.`);
  return value;
}

function oneOf<T extends string>(req: Request, name: string, allowed: readonly T[]): T | undefined {
  const value = param(req, name);
  if (value !== undefined && !allowed.includes(value as T)) {
    throw new BadRequest(`"${name}" must be one of ${allowed.join(", ")}.`);
  }
  return value as T | undefined;
}

function positiveInt(req: Request, name: string, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  const value = param(req, name);
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max) {
    const range = max === Number.MAX_SAFE_INTEGER ? "of at least 1" : `from 1 to ${max}`;
    throw new BadRequest(`"${name}" must be a whole number ${range}.`);
  }
  return Number(value);
}

export const ticketsRouter = Router();

// Any signed-in user (agent or admin) can read tickets.
ticketsRouter.use(requireAuth);

/**
 * GET /api/tickets?status=&category=&q=&page=&pageSize=
 * Most recently updated first. pageSize is capped at MAX_PAGE_SIZE.
 */
ticketsRouter.get("/", async (req, res) => {
  let status, category, search, page, pageSize;
  try {
    status = oneOf(req, "status", STATUSES);
    category = oneOf(req, "category", CATEGORIES);
    search = param(req, "q")?.trim();
    if (search && search.length > MAX_SEARCH_LENGTH) throw new BadRequest(`"q" is too long.`);
    page = positiveInt(req, "page", 1);
    pageSize = positiveInt(req, "pageSize", DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
  } catch (error) {
    if (error instanceof BadRequest) {
      res.status(400).json({ error: error.message });
      return;
    }
    throw error;
  }

  const where: Prisma.TicketWhereInput = {
    status,
    category,
    ...(search && {
      OR: [
        { subject: { contains: search, mode: "insensitive" } },
        { requesterEmail: { contains: search, mode: "insensitive" } },
      ],
    }),
  };

  const [total, tickets] = await prisma.$transaction([
    prisma.ticket.count({ where }),
    prisma.ticket.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        subject: true,
        requesterEmail: true,
        requesterName: true,
        status: true,
        category: true,
        createdAt: true,
        updatedAt: true,
        assignedTo: { select: { id: true, name: true } },
      },
    }),
  ]);

  res.json({ tickets, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) });
});

/** GET /api/tickets/stats: counts by status and category, and recently updated open tickets. */
ticketsRouter.get("/stats", async (_req, res) => {
  const [byStatusRows, byCategoryRows, total, recentOpen] = await prisma.$transaction([
    prisma.ticket.groupBy({ by: ["status"], orderBy: { status: "asc" }, _count: { _all: true } }),
    prisma.ticket.groupBy({ by: ["category"], orderBy: { category: "asc" }, _count: { _all: true } }),
    prisma.ticket.count(),
    prisma.ticket.findMany({
      where: { status: "OPEN" },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: RECENT_OPEN_LIMIT,
      select: { id: true, subject: true, requesterEmail: true, category: true, updatedAt: true },
    }),
  ]);
  // Every status and category is listed, with 0 when there are no tickets for it.
  const allCount = (c: unknown) => (c as { _all?: number } | undefined)?._all ?? 0;
  res.json({
    total,
    byStatus: Object.fromEntries(STATUSES.map((s) => [s, allCount(byStatusRows.find((r) => r.status === s)?._count)])),
    byCategory: Object.fromEntries(CATEGORIES.map((c) => [c, allCount(byCategoryRows.find((r) => r.category === c)?._count)])),
    recentOpen,
  });
});

/** The ticket shape returned by GET and PATCH /api/tickets/:id. */
const ticketDetailSelect = {
  id: true,
  subject: true,
  requesterEmail: true,
  requesterName: true,
  status: true,
  category: true,
  aiSummary: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  assignedTo: { select: { id: true, name: true } },
  parentTicket: { select: { id: true, subject: true } },
  followUps: { select: { id: true, subject: true }, orderBy: { id: "asc" } },
  messages: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      direction: true,
      sender: true,
      body: true,
      createdAt: true,
      author: { select: { id: true, name: true } },
      // Reply status for outbound messages (null for inbound). Errors stay on the admin view.
      outboxItem: { select: { status: true, sentAt: true, updatedAt: true } },
    },
  },
  auditEvents: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      action: true,
      details: true,
      actorType: true,
      createdAt: true,
      actorUser: { select: { id: true, name: true } },
    },
  },
} satisfies Prisma.TicketSelect;

function ticketId(raw: string): number | undefined {
  return /^\d+$/.test(raw) && Number(raw) <= 2147483647 ? Number(raw) : undefined;
}

/** GET /api/tickets/:id with messages (oldest first) and audit history (oldest first). */
ticketsRouter.get("/:id", async (req, res) => {
  const id = ticketId(req.params.id);
  if (id === undefined) {
    res.status(400).json({ error: "Ticket id must be a number." });
    return;
  }
  const ticket = await prisma.ticket.findUnique({ where: { id }, select: ticketDetailSelect });
  if (!ticket) {
    res.status(404).json({ error: "Ticket not found." });
    return;
  }
  res.json({ ticket });
});

/**
 * Allowed status changes. CLOSED is final: a closed ticket can't change at all.
 * (A reply to a closed ticket becomes a new follow-up ticket instead.)
 */
export const ALLOWED_TRANSITIONS: Record<TicketStatus, readonly TicketStatus[]> = {
  OPEN: ["RESOLVED"],
  RESOLVED: ["OPEN", "CLOSED"],
  CLOSED: [],
};

/** Ends the PATCH transaction with an HTTP error; nothing it wrote is kept. */
class PatchError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    /** Stable code for clients: NOT_FOUND, STALE_VERSION, TICKET_CLOSED, INVALID_TRANSITION, NO_CHANGE. */
    readonly code: string,
    message: string,
    readonly currentVersion?: number,
  ) {
    super(message);
  }
}

/**
 * PATCH /api/tickets/:id  body: { version, status?, category? }
 * `version` is the one the client last saw. If someone else changed the ticket since then,
 * returns 409 and changes nothing. Otherwise applies the change, bumps the version and writes
 * one USER audit event per changed field, all in one transaction. Origin is checked by
 * requireTrustedOrigin (mounted on /api).
 */
ticketsRouter.patch("/:id", async (req, res) => {
  const id = ticketId(req.params.id);
  if (id === undefined) {
    res.status(400).json({ error: "Ticket id must be a number." });
    return;
  }
  const body: unknown = req.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    res.status(400).json({ error: "Send a JSON object." });
    return;
  }
  const { version, status, category, categorySource, aiReason, ...extra } = body as Record<string, unknown>;
  const problems: string[] = [];
  if (Object.keys(extra).length > 0) problems.push(`Unknown field(s): ${Object.keys(extra).join(", ")}.`);
  if (!Number.isInteger(version) || (version as number) < 1) problems.push('"version" must be a whole number of at least 1.');
  if (status !== undefined && !STATUSES.includes(status as TicketStatus)) problems.push(`"status" must be one of ${STATUSES.join(", ")}.`);
  if (category !== undefined && !CATEGORIES.includes(category as TicketCategory)) problems.push(`"category" must be one of ${CATEGORIES.join(", ")}.`);
  if (status === undefined && category === undefined) problems.push('Send "status" and/or "category".');
  // An agent approving an AI category suggestion says so; the audit event records it.
  if (categorySource !== undefined && (categorySource !== "AI_SUGGESTION" || category === undefined)) problems.push('"categorySource" can only be "AI_SUGGESTION", together with "category".');
  if (aiReason !== undefined && (categorySource !== "AI_SUGGESTION" || typeof aiReason !== "string" || aiReason.length > 500)) problems.push('"aiReason" must be text up to 500 characters, with categorySource "AI_SUGGESTION".');
  if (problems.length > 0) {
    res.status(400).json({ error: problems.join(" ") });
    return;
  }

  const actorUserId = req.user!.id;
  const start = process.hrtime.bigint();
  // Technical log; the business record of the change is the audit event written below.
  const done = (result: string) =>
    log[result === "ok" ? "info" : "warn"]("ticket_action", {
      requestId: req.requestId,
      ticketId: id,
      userId: actorUserId,
      action: "ticket_update",
      fields: [status !== undefined && "status", category !== undefined && "category"].filter(Boolean),
      viaAI: categorySource === "AI_SUGGESTION" || undefined,
      durationMs: msSince(start),
      result,
    });
  try {
    await prisma.$transaction(async (tx) => {
      const current = await tx.ticket.findUnique({ where: { id }, select: { status: true, category: true, version: true } });
      if (!current) throw new PatchError(404, "NOT_FOUND", "Ticket not found.");
      // Check the version first: rules are judged against what the client actually saw.
      if (current.version !== version) {
        throw new PatchError(409, "STALE_VERSION", "The ticket was changed by someone else. Reload it and try again.", current.version);
      }
      if (current.status === "CLOSED") throw new PatchError(400, "TICKET_CLOSED", "The ticket is closed and can't be changed.");

      const newStatus = status !== undefined && status !== current.status ? (status as TicketStatus) : undefined;
      const newCategory = category !== undefined && category !== current.category ? (category as TicketCategory) : undefined;
      if (newStatus && !ALLOWED_TRANSITIONS[current.status].includes(newStatus)) {
        throw new PatchError(400, "INVALID_TRANSITION", `Can't change status from ${current.status} to ${newStatus}.`);
      }
      if (!newStatus && !newCategory) throw new PatchError(400, "NO_CHANGE", "Nothing to change: the ticket already has these values.");

      // The version condition makes a concurrent update lose cleanly (0 rows → 409).
      const { count } = await tx.ticket.updateMany({
        where: { id, version: current.version },
        data: { status: newStatus, category: newCategory, version: { increment: 1 } },
      });
      if (count === 0) throw new PatchError(409, "STALE_VERSION", "The ticket was changed by someone else. Reload it and try again.");

      const events: Prisma.AuditEventCreateManyInput[] = [];
      if (newStatus) events.push({ ticketId: id, action: "STATUS_CHANGED", details: { from: current.status, to: newStatus }, actorType: "USER", actorUserId });
      if (newCategory) {
        const viaAI = categorySource === "AI_SUGGESTION" ? { source: "AI_SUGGESTION", ...(typeof aiReason === "string" && { aiReason }) } : {};
        events.push({ ticketId: id, action: "CATEGORY_CHANGED", details: { from: current.category, to: newCategory, ...viaAI }, actorType: "USER", actorUserId });
      }
      await tx.auditEvent.createMany({ data: events });
    });
  } catch (error) {
    if (error instanceof PatchError) {
      done(error.code);
      res.status(error.status).json({ error: error.message, code: error.code, ...(error.currentVersion !== undefined && { currentVersion: error.currentVersion }) });
      return;
    }
    throw error;
  }

  done("ok");
  const ticket = await prisma.ticket.findUnique({ where: { id }, select: ticketDetailSelect });
  res.json({ ticket });
});
