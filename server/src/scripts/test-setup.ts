// Prepares the TEST database (server/.env.test), never the dev database:
// 1. refuses to run unless DATABASE_URL names a "_test" database that isn't the dev one;
// 2. creates that database if it doesn't exist;
// 3. applies the existing migrations (prisma migrate deploy; never resets);
// 4. adds the seed users (admin + demo agent) and the demo tickets if they are missing.
// Safe to re-run: existing rows are never changed or removed.
// Run with: npm run test:setup  (loads .env.test via --env-file, which sets HELPDESK_ENV=test)
import "../env.js";
import { PrismaPg } from "@prisma/adapter-pg";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { assertSafeTestDatabase, isTestEnv } from "../env.js";
import { PrismaClient } from "../generated/prisma/client.js";

async function main() {
  if (!isTestEnv) throw new Error("test:setup must run in test mode (HELPDESK_ENV=test from server/.env.test).");
  const url = process.env.DATABASE_URL!;
  const dbName = assertSafeTestDatabase(url);
  if (!/^[a-z0-9_]+$/.test(dbName)) throw new Error(`Unexpected test database name "${dbName}".`);
  const target = new URL(url);
  console.log(`Test database: ${target.hostname}:${target.port || 5432}/${dbName}\n`);

  // 1. Create the database if needed, through the server's maintenance database.
  const maintenanceUrl = new URL(url);
  maintenanceUrl.pathname = "/postgres";
  maintenanceUrl.search = "";
  const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: maintenanceUrl.toString() }) });
  try {
    const exists = await admin.$queryRaw<unknown[]>`SELECT 1 FROM pg_database WHERE datname = ${dbName}`;
    if (exists.length === 0) {
      await admin.$executeRawUnsafe(`CREATE DATABASE "${dbName}"`); // name checked above
      console.log(`1. Created database ${dbName}.`);
    } else {
      console.log(`1. Database ${dbName} already exists.`);
    }
  } finally {
    await admin.$disconnect();
  }

  // 2. Apply migrations to the test database only (DATABASE_URL is passed explicitly).
  console.log("2. Applying migrations...");
  const serverDir = path.resolve(import.meta.dirname, "../..");
  const migrate = spawnSync("npx prisma migrate deploy", {
    cwd: serverDir,
    env: { ...process.env, DATABASE_URL: url },
    stdio: "inherit",
    shell: true,
  });
  if (migrate.status !== 0) throw new Error("prisma migrate deploy failed.");

  // 3. Seed users and demo tickets. Imported now, after the checks, so the shared Prisma
  // client is only created once we know DATABASE_URL is the test database.
  const { prisma } = await import("../db.js");
  const { createUserWithPassword, UserExistsError } = await import("../users.js");
  const { seedDemoData, ticketCounts } = await import("../demo-data.js");
  const { seedKnowledgeBase } = await import("../kb.js");
  try {
    const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
    if (db !== dbName) throw new Error(`Connected to "${db}", expected "${dbName}".`);

    console.log("\n3. Seed users:");
    const seedUsers = [
      { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD, name: process.env.ADMIN_NAME ?? "Test Admin", role: "ADMIN" as const },
      { email: process.env.SEED_AGENT_EMAIL, password: process.env.SEED_AGENT_PASSWORD, name: process.env.SEED_AGENT_NAME ?? "Test Agent", role: "AGENT" as const },
    ];
    for (const u of seedUsers) {
      if (!u.email || !u.password) throw new Error("Set ADMIN_* and SEED_AGENT_* in server/.env.test.");
      try {
        await createUserWithPassword({ email: u.email, password: u.password, name: u.name, role: u.role });
        console.log(`   created ${u.role} ${u.email}`);
      } catch (error) {
        if (!(error instanceof UserExistsError)) throw error;
        console.log(`   exists  ${u.role} ${u.email}`);
      }
    }

    console.log("4. Knowledge base:");
    for (const kb of await seedKnowledgeBase(prisma)) console.log(`   ${kb.created ? "inserted" : "exists  "} ${kb.key} v${kb.version}`);
    console.log("5. Demo tickets:");
    for (const r of await seedDemoData(prisma)) {
      console.log(`   ${r.created ? "inserted" : "exists  "} ${r.messageId} (ticket #${r.ticketId})`);
    }
    const counts = await ticketCounts(prisma);
    console.log(`\nReady: ${db} has ${await prisma.user.count()} users and ${counts.total} tickets (${counts.open} open, ${counts.resolved} resolved, ${counts.closed} closed).`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(`\ntest:setup stopped: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
