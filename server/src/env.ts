// Loads environment variables. Import this first (db.ts and auth.ts do) instead of "dotenv/config".
//
// - Normally: server/.env (the dev database).
// - Test mode: server/.env.test (the test database). Test mode is on when HELPDESK_ENV=test
//   (set inside .env.test and loaded with `tsx --env-file=.env.test ...`) or under Vitest.
//   In test mode the database URL is checked: it must name a database ending in "_test"
//   that is not the dev database. Otherwise the process stops before touching anything.
import { config, parse } from "dotenv";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const SERVER_DIR = path.resolve(import.meta.dirname, "..");
export const DEV_ENV_FILE = path.join(SERVER_DIR, ".env");
export const TEST_ENV_FILE = path.join(SERVER_DIR, ".env.test");

export const isTestEnv = process.env.HELPDESK_ENV === "test" || process.env.VITEST === "true";

if (isTestEnv && !existsSync(TEST_ENV_FILE)) {
  throw new Error("Test mode needs server/.env.test. Copy server/.env.test.example to server/.env.test.");
}
// Values already in process.env (e.g. from --env-file) win; dotenv never overrides them.
config({ path: isTestEnv ? TEST_ENV_FILE : DEV_ENV_FILE, quiet: true });

if (isTestEnv) assertSafeTestDatabase(process.env.DATABASE_URL);

/** "host:port/database" for comparing connection strings. */
function databaseKey(url: string) {
  const u = new URL(url);
  return `${u.hostname.toLowerCase()}:${u.port || "5432"}/${decodeURIComponent(u.pathname.slice(1))}`;
}

/**
 * Throws unless `url` points at a test database: the database name ends in "_test" and it
 * is not the database in server/.env (the dev database). Called on every test-mode start.
 */
export function assertSafeTestDatabase(url: string | undefined): string {
  if (!url) throw new Error("DATABASE_URL is not set in server/.env.test.");
  let key: string;
  try {
    key = databaseKey(url);
  } catch {
    throw new Error("DATABASE_URL in server/.env.test is not a valid URL.");
  }
  const name = key.slice(key.indexOf("/") + 1);
  if (!name.endsWith("_test")) {
    throw new Error(`Refusing to use database "${name}" for tests: test database names must end in "_test".`);
  }
  if (existsSync(DEV_ENV_FILE)) {
    const devUrl = parse(readFileSync(DEV_ENV_FILE)).DATABASE_URL;
    if (devUrl && databaseKey(devUrl) === key) {
      throw new Error(`Refusing to run: the test DATABASE_URL points at the dev database (${key}).`);
    }
  }
  return name;
}
