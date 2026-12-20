// Creates a demo agent from SEED_AGENT_EMAIL, SEED_AGENT_PASSWORD and SEED_AGENT_NAME.
// Public sign-up stays disabled; this goes through createUserWithPassword (one transaction).
// Safe to re-run: if the email already exists, nothing is changed (not the password, not the role).
// Run with: npm run seed:agent  (from the repo root or the server folder)
import "dotenv/config";
import { prisma } from "../db.js";
import { createUserWithPassword, UserExistsError } from "../users.js";

async function main() {
  const email = process.env.SEED_AGENT_EMAIL;
  const password = process.env.SEED_AGENT_PASSWORD;
  if (!email || !password) {
    throw new Error("Set SEED_AGENT_EMAIL and SEED_AGENT_PASSWORD in server/.env first.");
  }

  try {
    const user = await createUserWithPassword({
      email,
      password,
      name: process.env.SEED_AGENT_NAME ?? "Agent",
      role: "AGENT",
    });
    console.log(`Created agent ${user.email}.`);
  } catch (error) {
    if (!(error instanceof UserExistsError)) throw error;
    console.log(`Agent ${email} already exists. Nothing changed.`);
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
