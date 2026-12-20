// Mail providers used by the outbox worker. Only MAIL_MODE=mock exists: it never sends email.
import { randomUUID } from "node:crypto";

export type OutgoingMail = {
  to: string;
  subject: string;
  body: string;
  /** Same key = same email. Providers must not deliver it twice (the outbox action id). */
  idempotencyKey: string;
};

/**
 * What the provider told us:
 * - sent: it accepted the email; `providerMessageId` is its id for it.
 * - failed: it did NOT send it. `retryable` means "try again later" (e.g. rate limit).
 * Anything else (an exception, a timeout) means the outcome is UNKNOWN: it may or may not
 * have been sent, so the worker must never resend it on its own.
 */
export type SendResult =
  | { status: "sent"; providerMessageId: string }
  | { status: "failed"; retryable: boolean; error: string };

export interface MailProvider {
  /** Stored on the message and outbox item, e.g. "mock". */
  readonly name: string;
  send(mail: OutgoingMail): Promise<SendResult>;
}

/**
 * Mock provider: returns a fake provider id and sends nothing. It honours idempotency keys
 * (same key → same id, counted once), like real providers do, and can act out problems from
 * the recipient address, so failures can be demoed without real email:
 *   mock-fail…@    → rejected (not retryable)
 *   mock-retry…@   → temporary failure (retryable)
 *   mock-unknown…@ → times out before answering (outcome unknown, nothing delivered)
 *   mock-lost…@    → "delivers", then the answer is lost (outcome unknown, but it WAS
 *                    delivered; a retry with the same key returns the same id)
 * `deliveries` records what a real provider would have delivered (one per key).
 */
export function createMockProvider() {
  const byKey = new Map<string, string>();
  const deliveries: { providerMessageId: string; mail: OutgoingMail }[] = [];
  const calls: OutgoingMail[] = [];
  const provider: MailProvider & { deliveries: typeof deliveries; calls: typeof calls } = {
    name: "mock",
    deliveries,
    calls,
    async send(mail) {
      calls.push(mail);
      const known = byKey.get(mail.idempotencyKey);
      if (known) return { status: "sent", providerMessageId: known }; // already delivered: same id, no new email
      const local = mail.to.split("@")[0].toLowerCase();
      if (local.startsWith("mock-fail")) return { status: "failed", retryable: false, error: "Mock provider rejected the recipient." };
      if (local.startsWith("mock-retry")) return { status: "failed", retryable: true, error: "Mock provider is rate limited; try later." };
      if (local.startsWith("mock-unknown")) throw new Error("Mock provider timed out before answering.");
      const providerMessageId = `mock-${randomUUID()}`;
      byKey.set(mail.idempotencyKey, providerMessageId);
      deliveries.push({ providerMessageId, mail });
      if (local.startsWith("mock-lost")) throw new Error("Mock provider connection dropped after delivering.");
      return { status: "sent", providerMessageId };
    },
  };
  return provider;
}

/** The provider for the MAIL_MODE environment variable (see mailProviderFor). */
export function mailProviderFromEnv(): MailProvider {
  return mailProviderFor(process.env.MAIL_MODE);
}

/** The provider for a mail mode. Throws unless it's "mock" (real sending isn't built). */
export function mailProviderFor(mode: string | undefined): MailProvider {
  if (mode === "mock") return createMockProvider();
  throw new Error(
    `MAIL_MODE must be "mock" (got ${mode === undefined ? "nothing" : `"${mode}"`}). Real email sending isn't implemented yet, so the worker won't start.`,
  );
}
