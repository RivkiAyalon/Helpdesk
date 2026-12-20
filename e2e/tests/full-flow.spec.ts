// The full support flow in a real browser, on the test database and test services only.
//
// Tickets can't be deleted and the test database is never reset, so each run receives its own
// copy of the course-login-001 email (same sender, subject and text, message id with a run
// suffix). Everything else follows the real path: inbound → AI suggestions → draft → approval →
// outbox worker (mock) → resolve → close → customer reply → follow-up ticket.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { ROOT, testEnv } from '../test-env.ts'

const { env, db, urls } = testEnv()
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
const fixture = JSON.parse(readFileSync(path.join(ROOT, 'server/fixtures/inbound/course-login.json'), 'utf8'))
const firstEmail = { ...fixture, messageId: `${fixture.messageId}-e2e-${RUN}` } // course-login-001-e2e-…
const AGENT_EDIT = `בדקתי את החשבון שלך (בדיקה ${RUN}).`

type IngestResult = { ticketId: number; outcome: 'CREATED' | 'THREADED' | 'FOLLOW_UP' | 'DUPLICATE'; created: boolean; parentTicketId?: number; messagesWithId: number; database: string }

/** Receives one email through receiveInboundMessage on the test database (server/src/scripts/e2e-inbox.ts). */
function ingest(email: object, name: string): IngestResult {
  const dir = path.join(ROOT, 'e2e/test-results/emails')
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${name}-${RUN}.json`)
  writeFileSync(file, JSON.stringify(email))
  const out = execFileSync(process.execPath, [path.join(ROOT, 'node_modules/tsx/dist/cli.mjs'), '--env-file=.env.test', 'src/scripts/e2e-inbox.ts', file], {
    cwd: path.join(ROOT, 'server'),
    env: { ...process.env, ...env, LOG_LEVEL: 'silent' },
    encoding: 'utf8',
  })
  const line = out.split('\n').find((l) => l.startsWith('E2E_RESULT '))
  if (!line) throw new Error(`No result from e2e-inbox:\n${out}`)
  const result = JSON.parse(line.slice('E2E_RESULT '.length)) as IngestResult
  expect(result.database, 'ingest must use the test database').toBe(db)
  return result
}

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login')
  await page.getByLabel('אימייל').fill(email)
  await page.getByLabel('סיסמה').fill(password)
  await page.getByRole('button', { name: 'התחברות' }).click()
  await expect(page.getByRole('button', { name: 'התנתקות' })).toBeVisible()
}

async function signOut(page: Page) {
  await page.getByRole('button', { name: 'התנתקות' }).click()
  await expect(page).toHaveURL(/\/login$/)
}

/** The ticket as the API returns it, read with the page's own session. */
async function apiTicket(page: Page, id: number) {
  const res = await page.request.get(`/api/tickets/${id}`)
  expect(res.ok()).toBe(true)
  return (await res.json()).ticket as {
    status: string
    category: string
    parentTicket: { id: number } | null
    followUps: { id: number }[]
    messages: { direction: string; body: string; outboxItem: { status: string } | null }[]
    auditEvents: { action: string; details: Record<string, unknown> | null }[]
  }
}

test('full flow: ingest, AI, reply, worker, resolve, close, follow-up, roles', async ({ page, browser }) => {
  let ticketId = 0

  await test.step('the services are the test services', async () => {
    const health = await page.request.get(`${urls.worker}/health`)
    expect(await health.json()).toMatchObject({ status: 'ok', mailMode: 'mock' })
    expect((await page.request.get(`${urls.server}/api/health`)).ok()).toBe(true)
  })

  await test.step('ingest course-login-001; a second ingest adds nothing', async () => {
    const first = ingest(firstEmail, 'course-login')
    expect(first).toMatchObject({ outcome: 'CREATED', created: true, messagesWithId: 1 })
    ticketId = first.ticketId
    const second = ingest(firstEmail, 'course-login-again')
    expect(second).toMatchObject({ outcome: 'DUPLICATE', created: false, ticketId, messagesWithId: 1 })
  })

  await test.step('sign in as the agent and open the ticket from the list', async () => {
    await signIn(page, env.SEED_AGENT_EMAIL, env.SEED_AGENT_PASSWORD)
    await page.getByRole('link', { name: 'פניות' }).first().click()
    await expect(page.getByRole('heading', { name: 'פניות' })).toBeVisible()
    await page.getByRole('searchbox').fill(fixture.from)
    await page.getByRole('searchbox').press('Enter')
    await page.locator(`a[href="/tickets/${ticketId}"]`).first().click()
    await expect(page).toHaveURL(new RegExp(`/tickets/${ticketId}$`))
    await expect(page.getByRole('heading', { level: 1, name: fixture.subject })).toBeVisible()
    expect((await apiTicket(page, ticketId)).messages).toHaveLength(1) // the duplicate added no message
  })

  await test.step('approve the "technical question" category suggestion', async () => {
    await page.getByRole('button', { name: 'הצעת קטגוריה' }).click()
    const suggestion = page.getByLabel('הצעת קטגוריה')
    await expect(suggestion).toContainText('שאלה טכנית')
    await expect(suggestion).toContainText('AI · דמה')
    await suggestion.getByRole('button', { name: 'אישור: שינוי ל"שאלה טכנית"' }).click()
    await expect(page.getByRole('status').filter({ hasText: /קטגוריה|עודכנה/ }).first()).toBeVisible()
    await expect(page.getByLabel('עדכון הפנייה').getByRole('combobox')).toHaveValue('TECHNICAL_QUESTION')
  })

  await test.step('show the AI summary', async () => {
    await page.getByRole('button', { name: 'סיכום הפנייה' }).click()
    const summary = page.getByLabel('סיכום הפנייה')
    await expect(summary).toBeVisible()
    await expect(summary.getByRole('heading', { name: 'הבעיה' })).toBeVisible()
    await expect(summary).toContainText('עדיין לא נשלחה תשובה.')
  })

  await test.step('a suggested reply cites KB-LOGIN-01', async () => {
    await page.getByRole('button', { name: 'הצעת תשובה' }).click()
    const suggested = page.getByLabel('הצעת תשובה')
    await expect(suggested).toBeVisible()
    await expect(suggested.locator('[data-kb-sources]')).toHaveAttribute('data-kb-sources', /(^|,)KB-LOGIN-01(,|$)/)
    await expect(suggested).toContainText('מקורות ממאגר הידע')
    await expect(suggested).toContainText('KB-LOGIN-01')
    await suggested.getByRole('button', { name: 'העתקה לעורך' }).click()
  })

  await test.step('edit the draft, preview and approve it', async () => {
    const editor = page.locator('#reply-body')
    await expect(editor).not.toHaveValue('')
    await editor.press('Control+End')
    await editor.pressSequentially(`\n${AGENT_EDIT}`)
    await page.getByRole('button', { name: 'שמירת טיוטה' }).click()
    await expect(page.getByText('הטיוטה שמורה')).toBeVisible()
    await page.getByRole('button', { name: 'תצוגה מקדימה' }).click()
    const preview = page.getByLabel('תצוגה מקדימה')
    await expect(preview).toContainText(fixture.from)
    await expect(preview).toContainText(`Re: ${fixture.subject}`)
    await expect(preview).toContainText(AGENT_EDIT)
    // A double click must still approve (and later send) exactly once.
    await preview.getByRole('button', { name: 'אישור ושליחה' }).dblclick()
    await expect(page.getByLabel('תצוגה מקדימה')).toHaveCount(0)
  })

  await test.step('the worker sends it once through the mock provider', async () => {
    const outbound = page.locator('li[id^="message-"]').filter({ hasText: AGENT_EDIT })
    await expect(outbound).toHaveCount(1)
    // The page re-fetches every 4 s while the reply is queued; the worker polls every second.
    await expect(outbound.locator('[data-reply-status]')).toHaveAttribute('data-reply-status', 'SENT', { timeout: 30_000 })
    await expect(outbound).toContainText('נשלחה')
    const t = await apiTicket(page, ticketId)
    const replies = t.messages.filter((m) => m.direction === 'OUTBOUND')
    expect(replies).toHaveLength(1)
    expect(replies[0]).toMatchObject({ outboxItem: { status: 'SENT' } })
    expect(t.auditEvents.filter((a) => a.action === 'REPLY_APPROVED')).toHaveLength(1)
    const sent = t.auditEvents.filter((a) => a.action === 'REPLY_SENT')
    expect(sent).toHaveLength(1) // exactly one mock result
    expect(sent[0].details).toMatchObject({ provider: 'mock', providerMessageId: expect.stringMatching(/mock/i) })
  })

  await test.step('resolve, then close (with confirmation), then refresh', async () => {
    const controls = page.getByLabel('עדכון הפנייה')
    await controls.getByRole('button', { name: 'סימון כנפתרה' }).click()
    await expect(controls.getByRole('button', { name: 'סגירת הפנייה' })).toBeVisible()
    await controls.getByRole('button', { name: 'סגירת הפנייה' }).click()
    await page.getByRole('alertdialog', { name: 'אישור סגירה' }).getByRole('button', { name: 'כן, לסגור' }).click()
    await expect(controls).toContainText('הפנייה סגורה. לא ניתן לשנות פנייה סגורה.')
    await page.reload()
    await expect(page.getByLabel('עדכון הפנייה')).toContainText('הפנייה סגורה')
    await expect(page.getByText('הפנייה סגורה, ולכן אי אפשר להשיב עליה.')).toBeVisible()
    const t = await apiTicket(page, ticketId)
    expect(t.status).toBe('CLOSED')
    expect(t.auditEvents.filter((a) => a.action === 'STATUS_CHANGED')).toHaveLength(2)
  })

  await test.step('a customer reply to the closed ticket opens a new linked ticket', async () => {
    const reply = {
      provider: 'fixture',
      messageId: `course-login-reply-e2e-${RUN}`,
      from: fixture.from,
      fromName: fixture.fromName,
      subject: `Re: ${fixture.subject}`,
      inReplyTo: `<${firstEmail.messageId}>`,
      references: `<${firstEmail.messageId}>`,
      body: 'שלום,\nזה עבד יום אחד ועכשיו השגיאה חזרה.',
    }
    const result = ingest(reply, 'course-login-reply')
    expect(result).toMatchObject({ outcome: 'FOLLOW_UP', created: true, parentTicketId: ticketId })
    expect(result.ticketId).not.toBe(ticketId)

    await page.reload()
    const followUpLink = page.locator(`a[href="/tickets/${result.ticketId}"]`)
    await expect(page.getByText('פניות המשך')).toBeVisible()
    await followUpLink.first().click()
    await expect(page).toHaveURL(new RegExp(`/tickets/${result.ticketId}$`))
    await expect(page.getByText('פתוחה').first()).toBeVisible()
    await expect(page.getByText('המשך של')).toBeVisible()
    await expect(page.locator(`a[href="/tickets/${ticketId}"]`)).toBeVisible()
    const followUp = await apiTicket(page, result.ticketId)
    expect(followUp).toMatchObject({ status: 'OPEN', parentTicket: { id: ticketId } })
    expect((await apiTicket(page, ticketId)).status).toBe('CLOSED') // the closed ticket is untouched
  })

  await test.step('the agent does not see the users page', async () => {
    await expect(page.getByRole('link', { name: 'משתמשים', exact: true })).toHaveCount(0)
    await page.goto('/users')
    await expect(page).toHaveURL(`${urls.client}/`)
    await expect(page.getByRole('heading', { name: 'משתמשים', exact: true })).toHaveCount(0)
    expect((await page.request.get('/api/users')).status()).toBe(403)
    await signOut(page)
  })

  await test.step('the admin sees the users page', async () => {
    const context = await browser.newContext()
    const admin = await context.newPage()
    await signIn(admin, env.ADMIN_EMAIL, env.ADMIN_PASSWORD)
    await admin.getByRole('link', { name: 'משתמשים', exact: true }).click()
    await expect(admin).toHaveURL(/\/users$/)
    await expect(admin.getByRole('heading', { name: 'משתמשים', exact: true })).toBeVisible()
    await expect(admin.getByText(env.SEED_AGENT_EMAIL)).toBeVisible()
    await signOut(admin)
    await context.close()
  })
})
