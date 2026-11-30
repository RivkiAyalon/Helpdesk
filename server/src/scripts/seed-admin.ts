// Creates the first admin user from ADMIN_EMAIL, ADMIN_PASSWORD and ADMIN_NAME.
// Public sign-up is disabled, so this is how the admin "deployed with the system" exists.
// Safe to re-run: does nothing if a user with that email already exists.
// Run with: npm run db:seed-admin  (from the repo root or the server folder)
import "dotenv/config";
import { prisma } from "../db.js";
import { createUserWithPassword, UserExistsError } from "../users.js";

async function main() {
  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) {
    throw new Error("Set ADMIN_EMAIL and ADMIN_PASSWORD in server/.env first.");
  }

  try {
    const user = await createUserWithPassword({
      email,
      password,
      name: process.env.ADMIN_NAME ?? "Admin",
      role: "ADMIN",
    });
    console.log(`Created admin ${user.email}.`);
  } catch (error) {
    if (!(error instanceof UserExistsError)) throw error;
    console.log(`Admin ${email} already exists. Nothing to do.`);
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
