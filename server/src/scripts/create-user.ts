// Creates a user who can log in. Stopgap until the admin user-management API (Phase 3).
// Run with:
//   npm run user:create -- --email agent@example.com --password "secret-pass" --name "Agent Name" [--role AGENT|ADMIN]
import "dotenv/config";
import { parseArgs } from "node:util";
import { prisma } from "../db.js";
import { createUserWithPassword } from "../users.js";

async function main() {
  const { values } = parseArgs({
    options: {
      email: { type: "string" },
      password: { type: "string" },
      name: { type: "string" },
      role: { type: "string", default: "AGENT" },
    },
  });
  const { email, password, name, role } = values;
  if (!email || !password || !name) {
    throw new Error('Usage: npm run user:create -- --email <email> --password <password> --name "<name>" [--role AGENT|ADMIN]');
  }
  if (role !== "AGENT" && role !== "ADMIN") throw new Error("--role must be AGENT or ADMIN.");

  const user = await createUserWithPassword({ email, password, name, role });
  console.log(`Created ${role} ${user.email} (id ${user.id}).`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
