import { runWithTransaction } from "@better-auth/core/context";
import { auth } from "./auth.js";
import type { Role } from "./generated/prisma/client.js";

export class UserExistsError extends Error {}

/**
 * Creates a user who can log in with email + password.
 * Public sign-up is disabled, so every account (admin or agent) is made here.
 * Uses the same steps as Better Auth's own sign-up (hash, create user, link a credential
 * account), all in one database transaction: either both rows are written or neither is.
 * Throws UserExistsError if the email is taken; an existing user is never modified.
 */
export async function createUserWithPassword(input: {
  email: string;
  password: string;
  name: string;
  role: Role;
}) {
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  if (!email || !name) throw new Error("Email and name are required.");

  const ctx = await auth.$context;
  const { minPasswordLength, maxPasswordLength } = ctx.password.config;
  if (input.password.length < minPasswordLength || input.password.length > maxPasswordLength) {
    throw new Error(`Password must be ${minPasswordLength}-${maxPasswordLength} characters.`);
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
