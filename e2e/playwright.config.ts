// Playwright browser test: runs only against the test database and the test services.
// Start it with `npm run test:e2e` (checks the test ports are free first). See docs/e2e.md.
import { defineConfig } from '@playwright/test'
import { ROOT, testEnv } from './test-env.ts'

const { env, urls } = testEnv()
// The services get exactly the .env.test values, so a DATABASE_URL or PORT exported in the
// shell can't send them to the dev database (tsx --env-file never overrides existing vars).
const serviceEnv = { ...env, LOG_LEVEL: 'warn' }

export default defineConfig({
  testDir: './tests',
  outputDir: './test-results',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list', { printSteps: true }], ['html', { outputFolder: './playwright-report', open: 'never' }]],
  use: {
    baseURL: urls.client,
    channel: 'chrome', // the installed Google Chrome; no browser download needed
    locale: 'he-IL',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  // Never reuse a running server: if a port is taken, Playwright stops with an error.
  webServer: [
    {
      name: 'server',
      command: 'npx tsx --env-file=.env.test src/index.ts',
      cwd: `${ROOT}/server`,
      url: `${urls.server}/api/health`,
      env: serviceEnv,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      name: 'worker',
      command: 'npx tsx --env-file=.env.test src/worker.ts',
      cwd: `${ROOT}/server`,
      url: `${urls.worker}/health`,
      env: { ...serviceEnv, WORKER_POLL_MS: '1000' },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      name: 'client',
      command: 'npx vite --mode test',
      cwd: `${ROOT}/client`,
      url: urls.client,
      env: serviceEnv,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
})
