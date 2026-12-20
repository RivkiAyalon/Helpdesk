import { errorFields, log, msSince } from "./log.js";
import type { Prisma, PrismaClient, TicketCategory, TicketStatus } from "./generated/prisma/client.js";

/** One email received from a provider (webhook payload, or a fixture file in demos). */
export type InboundMessageConfig = {
  /** Email provider name, e.g. "sendgrid", "mailgun", or "fixture" for demo files. */
  provider: string;
  /** The email's message id. With `provider` it identifies the email uniquely. */
  messageId: string;
  /** Requester's email address. */
  from: string;
  fromName?: string;
  subject: string;
  body: string;
  /** In-Reply-To header: the message id this email answers. */
  inReplyTo?: string;
  /** References header: earlier message ids in the conversation (string or list). */
  references?: string | string[];
  /** Only for demo data: a NEW ticket's starting state. Never used for replies or duplicates. */
  initialStatus?: TicketStatus;
  initialCategory?: TicketCategory;
};

export type ReceiveOutcome =
  /** A new ticket (no known thread, or a different sender). */
  | "CREATED"
  /** Added to an existing ticket that isn't closed; its status didn't change. */
  | "THREADED"
  /** A reply to a closed ticket: a new OPEN ticket whose parentTicketId is the closed one. */
  | "FOLLOW_UP"
  /** This provider + messageId was already received; nothing was written. */
  | "DUPLICATE";

export type ReceiveResult = {
  ticketId: number;
  outcome: ReceiveOutcome;
  /** true when a new ticket was created (CREATED or FOLLOW_UP). */
  created: boolean;
  /** For FOLLOW_UP: the closed ticket this one continues. */
  parentTicketId?: number;
};

/** Most message ids considered from References (the newest ones), to bound the lookup. */
const MAX_REFERENCES = 20;

/**
 * Turns an inbound email into a ticket or adds it to an existing one, in one transaction.
 *
 * Threading: the email belongs to an existing ticket only if In-Reply-To or References names
 * a message id we already stored (any provider) AND the sender is that ticket's requester.
 * A similar subject is never enough, and a different sender never joins someone else's
 * thread (their email becomes a new ticket).
 * - Matched ticket not closed → INBOUND message added; status and version unchanged; a
 *   SYSTEM "REPLY_RECEIVED" audit event.
 * - Matched ticket closed → new OPEN ticket with parentTicketId = the closed ticket.
 * - No match → new ticket (SYSTEM "TICKET_CREATED").
 * Idempotent: a repeated provider + messageId returns the ticket it went to, writing nothing.
 */
export async function receiveInboundMessage(
  prisma: PrismaClient,
  config: InboundMessageConfig,
): Promise<ReceiveResult> {
  const start = process.hrtime.bigint();
  const result = await receive(prisma, config).catch((error: unknown) => {
    log.error("inbound_receive", { action: "inbound_receive", provider: config.provider, durationMs: msSince(start), result: "error", ...errorFields(error, { message: false }) }); // may contain the sender address
    throw error;
  });
  // Technical log: ids and the outcome only. Never the sender's address, subject or body.
  log.info("inbound_receive", { action: "inbound_receive", ticketId: result.ticketId, parentTicketId: result.parentTicketId, provider: config.provider, durationMs: msSince(start), result: result.outcome });
  return result;
}

async function receive(prisma: PrismaClient, config: InboundMessageConfig): Promise<ReceiveResult> {
  const email = normalize(config);
  const key = { provider: email.provider, externalMessageId: email.messageId };

  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.message.findUnique({ where: { provider_externalMessageId: key }, select: { ticketId: true } });
      if (existing) return { ticketId: existing.ticketId, outcome: "DUPLICATE", created: false } as const;

      const message = {
        direction: "INBOUND" as const,
        sender: "CUSTOMER" as const,
        body: email.body,
        provider: email.provider,
        externalMessageId: email.messageId,
      };
      const thread = await findThread(tx, email);

      if (thread && thread.status !== "CLOSED") {
        await tx.message.create({ data: { ...message, ticketId: thread.id } });
        await tx.auditEvent.create({ data: { ticketId: thread.id, action: "REPLY_RECEIVED", actorType: "SYSTEM" } });
        // Mark recent activity. Status and version stay as they are: a reply doesn't
        // reopen a resolved ticket or conflict with an agent's pending edit.
        await tx.ticket.update({ where: { id: thread.id }, data: { updatedAt: new Date() } });
        return { ticketId: thread.id, outcome: "THREADED", created: false } as const;
      }

      const followUpOf = thread?.status === "CLOSED" ? thread.id : undefined;
      const ticket = await tx.ticket.create({
        data: {
          subject: email.subject,
          requesterEmail: email.from,
          requesterName: email.fromName,
          // Demo states only apply to brand-new tickets, never to follow-ups.
          status: followUpOf ? "OPEN" : email.initialStatus,
          category: followUpOf ? undefined : email.initialCategory,
          parentTicketId: followUpOf,
          messages: { create: message },
          auditEvents: {
            create: {
              action: "TICKET_CREATED",
              actorType: "SYSTEM",
              ...(followUpOf && { details: { followUpOf } }),
            },
          },
        },
        select: { id: true },
      });
      return followUpOf
        ? ({ ticketId: ticket.id, outcome: "FOLLOW_UP", created: true, parentTicketId: followUpOf } as const)
        : ({ ticketId: ticket.id, outcome: "CREATED", created: true } as const);
    });
  } catch (error) {
    // Two deliveries of the same email at once: the unique index rejects the second,
    // whose transaction rolls back. Return where the first one went.
    if ((error as { code?: unknown })?.code !== "P2002") throw error;
    const existing = await prisma.message.findUnique({ where: { provider_externalMessageId: key }, select: { ticketId: true } });
    if (!existing) throw error;
    return { ticketId: existing.ticketId, outcome: "DUPLICATE", created: false };
  }
}

/**
 * The ticket this email replies to, or null. Candidate ids are In-Reply-To first, then
 * References from newest to oldest. The first referenced message whose ticket belongs to
 * the same sender wins; messages on other people's tickets are ignored.
 */
async function findThread(tx: Prisma.TransactionClient, email: InboundMessageConfig) {
  const ids = referencedIds(email);
  if (ids.length === 0) return null;
  const known = await tx.message.findMany({
    where: { externalMessageId: { in: ids } },
    select: { externalMessageId: true, ticket: { select: { id: true, status: true, requesterEmail: true } } },
  });
  for (const id of ids) {
    const match = known.find((m) => m.externalMessageId === id && m.ticket.requesterEmail === email.from);
    if (match) return match.ticket;
  }
  return null;
}

function referencedIds(email: InboundMessageConfig): string[] {
  const refs = typeof email.references === "string" ? splitIds(email.references) : (email.references ?? []).flatMap(splitIds);
  const ordered = [...(email.inReplyTo ? splitIds(email.inReplyTo) : []), ...refs.slice(-MAX_REFERENCES).reverse()];
  return [...new Set(ordered.map(normalizeMessageId).filter((id) => id && id !== email.messageId))];
}

/** A header value may hold several ids: "<a@x> <b@y>" or "a, b". */
function splitIds(value: string): string[] {
  const bracketed = value.match(/<[^<>]+>/g);
  return bracketed ?? value.split(/[\s,]+/);
}

/** "<abc@mail>" and "abc@mail" are the same message id. */
export function normalizeMessageId(id: string): string {
  return id.trim().replace(/^<(.*)>$/, "$1").trim();
}

/**
 * Checks the shape of untrusted input (a parsed JSON file or webhook body).
 * It never reads initialStatus / initialCategory: a sender must not choose a ticket's state.
 */
export function parseInboundMessage(input: unknown): InboundMessageConfig {
  if (typeof input !== "object" || input === null) throw new Error("Inbound message must be a JSON object.");
  const o = input as Record<string, unknown>;
  const text = (field: string, optional = false) => {
    const value = o[field];
    if (value === undefined && optional) return undefined;
    if (typeof value !== "string") throw new Error(`Inbound message field "${field}" must be a string.`);
    return value;
  };
  const references = o.references;
  if (references !== undefined && typeof references !== "string" && !(Array.isArray(references) && references.every((r) => typeof r === "string"))) {
    throw new Error('Inbound message field "references" must be a string or a list of strings.');
  }
  return {
    provider: text("provider")!,
    messageId: text("messageId")!,
    from: text("from")!,
    fromName: text("fromName", true),
    subject: text("subject")!,
    body: text("body")!,
    inReplyTo: text("inReplyTo", true),
    references: references as string | string[] | undefined,
  };
}

function normalize(config: InboundMessageConfig): InboundMessageConfig {
  const provider = config.provider.trim();
  const messageId = normalizeMessageId(config.messageId);
  const from = config.from.trim().toLowerCase();
  const subject = config.subject.trim();
  if (!provider || !messageId) throw new Error("provider and messageId are required.");
  if (!/^[^\s@]+@[^\s@]+$/.test(from)) throw new Error(`Invalid sender address: ${config.from}`);
  return {
    ...config,
    provider,
    messageId,
    from,
    fromName: config.fromName?.trim() || undefined,
    subject: subject || "(no subject)",
  };
}
