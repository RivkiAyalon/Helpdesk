import { defineConfig } from "vitest/config";

// Integration tests run against the TEST database only: under Vitest, src/env.ts loads
// server/.env.test and refuses to start unless DATABASE_URL is a "_test" database that
// isn't the dev one. Prepare the database first with `npm run test:setup`.
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    env: { HELPDESK_ENV: "test" },
    // Test files share one database, so run them one at a time.
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
