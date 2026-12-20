# Browser test (Playwright)

One end-to-end test drives the whole support flow in a real Chrome window: `e2e/tests/full-flow.spec.ts`. It runs **only** against the test database (`helpdesk_test`) and test services it starts itself.

```bash
npm run test:setup        # once: test database, seed users, KB articles
npm run test:e2e          # check the test ports, start the test services, run the test
npm run test:e2e:report   # open the HTML report of the last run
```

It uses the installed Google Chrome (`channel: 'chrome'`), so no browser download is needed. The dev server (`npm run dev`, ports 3000 / 5173) can keep running alongside it.

## Test services only

| Service | Port | Started with |
| --- | --- | --- |
| Server (API) | 3100 | `tsx --env-file=.env.test src/index.ts` |
| Client (Vite, `--mode test`) | 5273 | `vite --mode test` (strict port) |
| Worker (`MAIL_MODE=mock`, polls every second) | 3200 (`/health`) | `tsx --env-file=.env.test src/worker.ts` |

The test refuses to run against anything else:
- **Settings:** `e2e/test-env.ts` reads `server/.env.test` only. It stops unless `HELPDESK_ENV=test`, the database name ends in `_test` and differs from the one in `server/.env`, no port is a dev port (3000 / 5173), `MAIL_MODE` and `AI_MODE` are `mock`, and `CLIENT_ORIGIN` is the test client.
- **Busy ports:** `e2e/check-ports.ts` runs first and stops with a clear message if 3100, 5273 or 3200 is already in use (for example by `npm run dev:test` or `npm run worker:test`):
  ```
  ✖ Browser test not started: worker port 3200 is already in use.
    The test starts its own test server, client and worker and never reuses running ones.
  ```
  If Playwright is started directly (`npx playwright test -c e2e`), `reuseExistingServer: false` refuses a busy port too.
- **Environment:** the services get the `.env.test` values explicitly, so a `DATABASE_URL` exported in the shell can't redirect them. The server and worker also run their own `assertSafeTestDatabase` check.
- **Ingesting email:** `server/src/scripts/e2e-inbox.ts` refuses to run outside test mode. It reports the database it used, and the test checks that this is `helpdesk_test`.

## What the test covers

Each step is a `test.step`, so the report shows exactly where a failure happened:

1. The worker's health check answers with `mailMode: "mock"`.
2. **Ingest course-login-001** through `receiveInboundMessage`: `CREATED`. The same email again: `DUPLICATE`, still one message.
3. **Sign in as the agent**, search the list by the sender, open the ticket.
4. **Category suggestion** "שאלה טכנית" (marked "AI · דמה"), approved; the category select shows `TECHNICAL_QUESTION`.
5. **Summary** shown (problem, "עדיין לא נשלחה תשובה.").
6. **Suggested reply** citing `KB-LOGIN-01` under "מקורות ממאגר הידע", copied to the editor.
7. **Edit, save, preview** (recipient and "Re:" subject from the server), then **approve with a double click**.
8. **Worker:** the reply turns "נשלחה" (`SENT`). There is exactly one outbound message, one `REPLY_APPROVED` and **one** `REPLY_SENT` audit event, with `provider: "mock"`.
9. **Resolve, then close** through the inline confirmation, then **refresh**: still closed, no reply editor, two `STATUS_CHANGED` events.
10. **Customer reply** to the closed ticket: `FOLLOW_UP`. The closed ticket lists it under "פניות המשך"; the new ticket is OPEN and links back ("המשך של"). The closed ticket stays closed.
11. **Agent** has no "משתמשים" link, `/users` sends them to `/`, and `GET /api/users` returns 403.
12. **Admin**, in a separate browser context, sees the users page with the agent listed.

Both sessions are signed out at the end.

## Data it leaves behind

Tickets can never be deleted, and the test database is never reset. So each run receives its **own copy** of course-login-001: same sender, subject and text, with the message id `course-login-001-e2e-<run>`. The second ingest repeats that exact id. Each run therefore adds 2 tickets (the closed one and its follow-up) to `helpdesk_test`. It never touches the dev database. Checked: dev tickets were 3 before and after two runs.

## Reports and failures

- **HTML report:** `e2e/playwright-report/index.html`, written on every run (`npm run test:e2e:report` opens it).
- **On failure:** a trace (`trace.zip`: DOM snapshots, network, console, each action) and a screenshot go to `e2e/test-results/<test>/` and are attached to the report. Open the trace with `npx playwright show-trace <path>/trace.zip`.
- **Video:** not recorded, since it would need an extra ffmpeg download.

Both folders are gitignored.
