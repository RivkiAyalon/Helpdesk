import { Router, type Request } from "express";
import { prisma } from "../db.js";
import type { Prisma, TicketCategory, TicketStatus } from "../generated/prisma/client.js";
import { requireAuth } from "../middleware/auth.js";

const STATUSES: readonly TicketStatus[] = ["OPEN", "RESOLVED", "CLOSED"];
const CATEGORIES: readonly TicketCategory[] = ["GENERAL_QUESTION", "TECHNICAL_QUESTION", "REFUND_REQUEST"];
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 50;
const MAX_SEARCH_LENGTH = 200;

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

/** GET /api/tickets/:id with messages (oldest first) and audit history (oldest first). */
ticketsRouter.get("/:id", async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) {
    res.status(400).json({ error: "Ticket id must be a number." });
    return;
  }
  const id = Number(req.params.id);
  const ticket = await prisma.ticket.findUnique({
    where: { id },
    select: {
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
        },
      },
      auditEvents: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          action: true,
          actorType: true,
          createdAt: true,
          actorUser: { select: { id: true, name: true } },
        },
      },
    },
  });
  if (!ticket) {
    res.status(404).json({ error: "Ticket not found." });
    return;
  }
  res.json({ ticket });
});
