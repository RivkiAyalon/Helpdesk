import type { PrismaClient, TicketCategory, TicketStatus } from "./generated/prisma/client.js";

/** One email received from a provider (webhook payload, or a fixture file in demos). */
export type InboundMessageConfig = {
  /** Email provider name, e.g. "sendgrid", "mailgun", or "fixture" for demo files. */
  provider: string;
  /** The provider's id for this email. With `provider` it identifies the email uniquely. */
  messageId: string;
  /** Requester's email address. */
  from: string;
  fromName?: string;
  subject: string;
  body: string;
  /** Only for demo data: the new ticket's starting state. Ignored if the email was already received. */
  initialStatus?: TicketStatus;
  initialCategory?: TicketCategory;
};

export type ReceiveResult = {
  ticketId: number;
  /** false when this provider + messageId was already received; nothing was written. */
  created: boolean;
};

/**
 * Turns a new inbound email into a ticket: creates the ticket, its INBOUND message and a
 * SYSTEM "TICKET_CREATED" audit event in one transaction (all three rows, or none).
 * Idempotent: if this provider + messageId was already received (e.g. a webhook retry),
 * returns the existing ticket and writes nothing.
 */
export async function receiveInboundMessage(
  prisma: PrismaClient,
  config: InboundMessageConfig,
): Promise<ReceiveResult> {
  const email = normalize(config);
  const key = { provider: email.provider, externalMessageId: email.messageId };

  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.message.findUnique({
        where: { provider_externalMessageId: key },
        select: { ticketId: true },
      });
      if (existing) return { ticketId: existing.ticketId, created: false };

      const ticket = await tx.ticket.create({
        data: {
          subject: email.subject,
          requesterEmail: email.from,
          requesterName: email.fromName,
          status: email.initialStatus,
          category: email.initialCategory,
          messages: {
            create: {
              direction: "INBOUND",
              sender: "CUSTOMER",
              body: email.body,
              provider: email.provider,
              externalMessageId: email.messageId,
            },
          },
          auditEvents: { create: { action: "TICKET_CREATED", actorType: "SYSTEM" } },
        },
        select: { id: true },
      });
      return { ticketId: ticket.id, created: true };
    });
  } catch (error) {
    // Two deliveries of the same email at once: the unique index rejects the second,
    // whose transaction rolls back. Return the ticket the first one created.
    if ((error as { code?: unknown })?.code !== "P2002") throw error;
    const existing = await prisma.message.findUnique({
      where: { provider_externalMessageId: key },
      select: { ticketId: true },
    });
    if (!existing) throw error;
    return { ticketId: existing.ticketId, created: false };
  }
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
  return {
    provider: text("provider")!,
    messageId: text("messageId")!,
    from: text("from")!,
    fromName: text("fromName", true),
    subject: text("subject")!,
    body: text("body")!,
  };
}

function normalize(config: InboundMessageConfig): InboundMessageConfig {
  const provider = config.provider.trim();
  const messageId = config.messageId.trim();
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
