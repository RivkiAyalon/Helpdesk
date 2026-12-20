import { runWithTransaction } from "@better-auth/core/context";
import { auth } from "./auth.js";
import type { Prisma, Role } from "./generated/prisma/client.js";

export class UserExistsError extends Error {}
/** Invalid input (empty name, bad email, password length). Safe to show to the caller. */
export class UserInputError extends Error {}

export const MAX_NAME_LENGTH = 100;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Trims and checks a name; throws UserInputError. */
export function normalizeName(name: string) {
  const trimmed = name.trim();
  if (!trimmed) throw new UserInputError("Name is required.");
  if (trimmed.length > MAX_NAME_LENGTH) throw new UserInputError(`Name must be at most ${MAX_NAME_LENGTH} characters.`);
  return trimmed;
}

/** Trims, lower-cases and checks an email address; throws UserInputError. */
export function normalizeEmail(email: string) {
  const normalized = email.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(normalized) || normalized.length > 254) throw new UserInputError("Email address is not valid.");
  return normalized;
}

/**
 * Creates a user who can log in with email + password.
 * Public sign-up is disabled, so every account (admin or agent) is made here.
 * Uses the same steps as Better Auth's own sign-up (hash, create user, link a credential
 * account), all in one database transaction: either both rows are written or neither is.
 * Throws UserExistsError if the email is taken (an existing user is never modified) and
 * UserInputError for invalid input.
 */
export async function createUserWithPassword(input: {
  email: string;
  password: string;
  name: string;
  role: Role;
}) {
  const email = normalizeEmail(input.email);
  const name = normalizeName(input.name);

  const ctx = await auth.$context;
  const { minPasswordLength, maxPasswordLength } = ctx.password.config;
  if (input.password.length < minPasswordLength || input.password.length > maxPasswordLength) {
    throw new UserInputError(`Password must be ${minPasswordLength}-${maxPasswordLength} characters.`);
  }
  const hash = await ctx.password.hash(input.password); // slow, so done before the transaction

  try {
    return await runWithTransaction(ctx.adapter, async () => {
      if (await ctx.internalAdapter.findUserByEmail(email)) {
        throw new UserExistsError(`A user with email ${email} already exists.`);
      }
      const user = await ctx.internalAdapter.createUser(
        { email, name, role: input.role, emailVerified: true },
        { method: "admin" },
      );
      await ctx.internalAdapter.linkAccount({
        userId: user.id,
        providerId: "credential",
        accountId: user.id,
        password: hash,
      });
      return user;
    });
  } catch (error) {
    // Two runs at once: the unique email constraint rejects the second insert.
    if ((error as { code?: unknown })?.code === "P2002") {
      throw new UserExistsError(`A user with email ${email} already exists.`);
    }
    throw error;
  }
}

/** Why a user can't be deleted. `code` is stable for clients; `message` explains it. */
export class UserDeleteBlocked extends Error {
  constructor(
    readonly code: "SELF_DELETE" | "LAST_ADMIN" | "HAS_ASSIGNED_TICKETS",
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/**
 * Deletes a user, with the rules checked inside the caller's transaction `tx`:
 * - nobody can delete themselves;
 * - the last admin can't be deleted (admin rows are locked, so two admins can't
 *   delete each other at the same moment);
 * - a user still assigned to tickets that aren't closed can't be deleted (reassign first).
 * Ticket history is kept: messages and audit events stay, and their author/actor becomes
 * null ("deleted user"). Assignments on closed tickets are cleared. The user's sessions are
 * revoked and their login accounts (password, Google) are removed with the user.
 * Returns null if the user doesn't exist.
 */
export async function deleteUserChecked(tx: Prisma.TransactionClient, actorId: string, targetId: string) {
  if (actorId === targetId) {
    throw new UserDeleteBlocked("SELF_DELETE", "You can't delete your own account.");
  }
  const target = await tx.user.findUnique({ where: { id: targetId }, select: { id: true, email: true, role: true } });
  if (!target) return null;

  if (target.role === "ADMIN") {
    // Lock every admin row until this transaction ends, then count.
    const admins = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM users WHERE role = 'ADMIN' FOR UPDATE`;
    if (admins.length <= 1) {
      throw new UserDeleteBlocked("LAST_ADMIN", "This is the last admin. Make another user an admin before deleting it.");
    }
  }

  const activeAssignments = await tx.ticket.count({ where: { assignedToId: targetId, status: { not: "CLOSED" } } });
  if (activeAssignments > 0) {
    throw new UserDeleteBlocked(
      "HAS_ASSIGNED_TICKETS",
      `This user is still assigned to ${activeAssignments} ticket(s) that are not closed. Reassign them first.`,
      { assignedTickets: activeAssignments },
    );
  }

  // Revoke sessions explicitly (the cascade would too), then delete. Accounts cascade;
  // messages, audit events and closed-ticket assignments are set to null by their FKs.
  const { count: revokedSessions } = await tx.session.deleteMany({ where: { userId: targetId } });
  await tx.user.delete({ where: { id: targetId } });
  return { ...target, revokedSessions };
}
