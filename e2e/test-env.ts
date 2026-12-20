// Reads server/.env.test (never server/.env) and checks it really describes the test services.
// Shared by the Playwright config, the port check and the test itself.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parseEnv } from 'node:util'

export const ROOT = path.resolve(import.meta.dirname, '..')
const TEST_ENV_FILE = path.join(ROOT, 'server/.env.test')
const DEV_ENV_FILE = path.join(ROOT, 'server/.env')

const DEV_PORTS = [3000, 5173]

function load(file: string) {
  return parseEnv(readFileSync(file, 'utf8')) as Record<string, string | undefined>
}

function dbName(url: string | undefined) {
  try {
    return new URL(url ?? '').pathname.replace(/^\//, '')
  } catch {
    return ''
  }
}

/** The test settings, after checking they can't point at the dev database or dev ports. */
export function testEnv() {
  if (!existsSync(TEST_ENV_FILE)) throw new Error('server/.env.test is missing. Copy server/.env.test.example and run npm run test:setup.')
  const env = load(TEST_ENV_FILE)
  const need = ['HELPDESK_ENV', 'DATABASE_URL', 'PORT', 'CLIENT_PORT', 'WORKER_PORT', 'CLIENT_ORIGIN', 'MAIL_MODE', 'AI_MODE', 'ADMIN_EMAIL', 'ADMIN_PASSWORD', 'SEED_AGENT_EMAIL', 'SEED_AGENT_PASSWORD']
  const missing = need.filter((k) => !env[k])
  if (missing.length) throw new Error(`server/.env.test is missing: ${missing.join(', ')}`)
  if (env.HELPDESK_ENV !== 'test') throw new Error('server/.env.test must set HELPDESK_ENV=test.')
  const db = dbName(env.DATABASE_URL)
  if (!db.endsWith('_test')) throw new Error(`The test database name must end in "_test" (got "${db}").`)
  if (existsSync(DEV_ENV_FILE) && dbName(load(DEV_ENV_FILE).DATABASE_URL) === db) throw new Error('server/.env.test points at the dev database. Refusing to run.')
  const ports = { server: Number(env.PORT), client: Number(env.CLIENT_PORT), worker: Number(env.WORKER_PORT) }
  for (const [name, port] of Object.entries(ports)) {
    if (!Number.isInteger(port) || DEV_PORTS.includes(port)) throw new Error(`The test ${name} port must not be a dev port (got ${port}).`)
  }
  if (env.MAIL_MODE !== 'mock') throw new Error('The browser test needs MAIL_MODE=mock in server/.env.test.')
  if (env.AI_MODE !== 'mock') throw new Error('The browser test needs AI_MODE=mock in server/.env.test.')
  if (env.CLIENT_ORIGIN !== `http://localhost:${ports.client}`) throw new Error(`CLIENT_ORIGIN must be http://localhost:${ports.client}.`)
  return {
    env: env as Record<string, string>,
    db,
    ports,
    urls: {
      server: `http://localhost:${ports.server}`,
      client: `http://localhost:${ports.client}`,
      worker: `http://localhost:${ports.worker}`,
    },
  }
}
