// Runs before Playwright (npm run test:e2e): the test server, client and worker ports must be
// free, so the test starts its own test services and can never talk to something else (an old
// test server, or a dev service moved to that port). Exits 1 with a clear message otherwise.
import net from 'node:net'
import { testEnv } from './test-env.ts'

function inUse(port: number, host: string) {
  return new Promise<boolean>((resolve) => {
    const server = net.createServer()
    server.once('error', (e: NodeJS.ErrnoException) => resolve(e.code === 'EADDRINUSE' || e.code === 'EACCES'))
    server.once('listening', () => server.close(() => resolve(false)))
    server.listen(port, host)
  })
}

try {
  const { ports, db } = testEnv()
  const busy: string[] = []
  for (const [name, port] of Object.entries(ports)) {
    const hosts = await Promise.all(['127.0.0.1', '::1', '0.0.0.0'].map((h) => inUse(port, h).catch(() => false)))
    if (hosts.some(Boolean)) busy.push(`${name} port ${port}`)
  }
  if (busy.length) {
    console.error(`\n✖ Browser test not started: ${busy.join(', ')} ${busy.length > 1 ? 'are' : 'is'} already in use.`)
    console.error('  The test starts its own test server, client and worker and never reuses running ones.')
    console.error('  Stop whatever is using the port (for example "npm run dev:test" or "npm run worker:test") and try again.\n')
    process.exit(1)
  }
  console.log(`Test ports free (server ${ports.server}, client ${ports.client}, worker ${ports.worker}); database ${db}.`)
} catch (error) {
  console.error(`\n✖ Browser test not started: ${error instanceof Error ? error.message : error}\n`)
  process.exit(1)
}
