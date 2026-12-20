import "./env.js";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { prisma } from "./db.js";

// Reads BETTER_AUTH_SECRET and BETTER_AUTH_URL from the environment.
export const auth = betterAuth({
  // transaction: true makes multi-step writes (e.g. user + credential account) atomic.
  database: prismaAdapter(prisma, { provider: "postgresql", transaction: true }),
  emailAndPassword: {
    enabled: true,
    // Admins create agents (project-scope.md); no public registration.
    disableSignUp: true,
  },
  // Google is an extra login method for existing users, never a way to sign up.
  // Signing in with Google auto-links to the user with the same email, because Google
  // verifies emails and our users are created with emailVerified: true.
  // Enabled only when credentials are set, so local dev works without them.
  socialProviders:
    process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
      ? {
          google: {
            clientId: process.env.GOOGLE_CLIENT_ID,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET,
            disableSignUp: true,
            prompt: "select_account",
          },
        }
      : {},
  account: {
    accountLinking: {
      enabled: true,
      // Linked emails must match the user's email, so nobody can attach someone else's identity.
      allowDifferentEmails: false,
    },
  },
  user: {
    additionalFields: {
      role: {
        type: ["ADMIN", "AGENT"],
        required: false,
        defaultValue: "AGENT",
        input: false, // clients can never set their own role
      },
    },
  },
  trustedOrigins: process.env.CLIENT_ORIGIN ? [process.env.CLIENT_ORIGIN] : [],
});

export type Session = typeof auth.$Infer.Session;
