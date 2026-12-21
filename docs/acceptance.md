# Acceptance report: Assignment 2

The 12 acceptance checks from the assignment ("בדיקות קבלה לפני הגשה"), each with its **real** result and where the evidence is. Run on **2026-12-20** (the clean-copy and Data Grid checks on 2026-12-21) on the `feat/better-auth` branch, Windows 11, Node 24.19.0, PostgreSQL 17 in Docker.

Status key:
- **Pass:** run on that date, all assertions passed.
- **Pass (manual)**: checked by hand in Chrome on the date shown, not automated.
- **Not run:** not done; the reason is given.

## Automated runs behind this report

| Run | Command | Result | Evidence |
| --- | --- | --- | --- |
| Integration tests (Vitest + Supertest, `helpdesk_test`) | `npm test` | **144 of 144 passed**, 9 files, 40 s | [evidence/vitest-run.txt](evidence/vitest-run.txt) |
| Browser test (Playwright, Chrome, isolated test services) | `npm run test:e2e` | **1 test, 12 of 12 steps passed**, 21 s | [evidence/e2e-run.txt](evidence/e2e-run.txt); HTML report in `e2e/playwright-report/` (local, gitignored) |
| Database rules on the dev database, rolled back | `npm run db:test` | **PASS** (no data left) | [evidence/db-test-run.txt](evidence/db-test-run.txt) |
| Build | `npm run build` | Pass | |

The test files are in `server/tests/`, and the browser test is `e2e/tests/full-flow.spec.ts`. Test names below are quoted from them.

## The 12 checks

### 1. Sign-in, sign-out and sign-up: **Pass**
**Required:** the admin and the agent can sign in; sign-out ends the session; public sign-up creates no account.

**Result:**
- **Sign-in:** the admin and agents sign in (`smoke.test.ts` "lets the seeded admin sign in…"; every test file signs in both roles). The browser test signs in the agent and then the admin through the login page.
- **Sign-out ends the session:** `authz.test.ts` "a session cookie stops working after sign-out" and "a session revoked from another device stops working".
- **No public sign-up:** "public sign-up creates no account" returns 400, writes no user or account row, and that email can't sign in, also with `role: "ADMIN"`.

**Evidence:** `server/tests/authz.test.ts`, `server/tests/smoke.test.ts`, [evidence/vitest-run.txt](evidence/vitest-run.txt), [evidence/e2e-run.txt](evidence/e2e-run.txt) steps 1.3 and 1.12.

### 2. Read and write permissions: **Pass**
**Required:** on `/api/users`, with a trusted Origin and valid input, no session gets 401 and an agent gets 403. A forged role, an invalid session and a foreign Origin allow nothing and change nothing.

**Result:**
- **No session → 401, agent → 403** on every `/api/users` route ("writes with a trusted Origin but no session are 401 and change nothing", "gets 403 on every /api/users route and nothing changes"). A database snapshot before and after shows no change.
- **Forged role:** query, header or body; Better Auth `update-user`; a role field on create or edit, or in a ticket update. All refused.
- **Invalid session → 401:** a tampered cookie, a revoked session, a deleted user.
- **Foreign or missing Origin → 403** on every write, including Better Auth's own routes. That was finding F1 in the audit, fixed.

**Evidence:** `server/tests/authz.test.ts` (34 tests), [permissions-audit.md](permissions-audit.md), [evidence/vitest-run.txt](evidence/vitest-run.txt).

### 3. User management: **Pass**
**Required:** an admin creates an agent who can sign in. A duplicate email, self-deletion and deleting the last admin are refused, and history is kept.

**Result:** `acceptance.test.ts` → "3. user management":
- **New agent:** created through `POST /api/users` (role AGENT, set by the server, one credential account); signs in; `/api/me` shows AGENT.
- **Duplicate email (different case):** 409 `EMAIL_TAKEN`, no extra user or account row.
- **Self-delete:** 409 `SELF_DELETE`.
- **Last admin:** `LAST_ADMIN`, checked in a rolled-back transaction.
- **History kept:** deleting an agent who approved a reply leaves the message and the `REPLY_APPROVED` event, with author and actor set to null, and their session gets 401 at once.
- `npm run db:test` checks the same rules on the dev database (rolled back), plus `HAS_ASSIGNED_TICKETS`.

**Evidence:** `server/tests/acceptance.test.ts`, [evidence/vitest-run.txt](evidence/vitest-run.txt), [evidence/db-test-run.txt](evidence/db-test-run.txt). Manual check in Chrome on 2026-12-20: README "User management".

### 4. Intake and demo data: **Pass**
**Required:** the same message is stored once, also when it arrives concurrently and after a restart. The three starting fixtures give the specified counts.

**Result:**
- **Concurrent:** the same new email delivered 5 times at once gives one ticket and one message (1 CREATED, 4 DUPLICATE) — `acceptance.test.ts`. The same holds for a reply delivered several times at once (`inbound-threading.test.ts`).
- **After a restart:** the browser test ingests course-login-001 from a separate process each time; the second process returns `DUPLICATE` with still 1 message (step 1.2).
- **Counts:** the fixtures start as 2 open + 1 resolved and 2 general + 1 refund. Seeding again adds nothing, and each demo message exists once.

**Evidence:** `server/tests/acceptance.test.ts`, `server/tests/inbound-threading.test.ts`, [evidence/e2e-run.txt](evidence/e2e-run.txt) step 1.2. The first seed of a fresh database (2 open, 1 resolved) is recorded in the README test-database table (2026-12-20).

### 5. List and dashboard: **Pass** (states: **Pass (manual)**)
**Required:** search, filter, sort and pagination work; dashboard counts match the database and the list; loading, empty and error states exist.

**Result:**
- **List queries:** search, filter, sort by last update and pagination checked on the test's own tickets; bad or repeated parameters give 400.
- **Dashboard counts** equal `count(*)` in the database and the totals of the matching list queries, for every status and category (`acceptance.test.ts` → "5. list and dashboard").
- **Loading, empty and error states** were checked by hand in Chrome on 2026-12-20: "טוען פניות…", "לא נמצאו פניות שמתאימות לסינון.", an error with a working "נסו שוב", and an unknown or bad id. They are not automated.

**Evidence:** `server/tests/acceptance.test.ts`, [evidence/vitest-run.txt](evidence/vitest-run.txt); README "Tickets pages" table (manual).

### 6. Statuses and concurrency: **Pass**
**Required:** `open → resolved → open → resolved → closed` is still there after a refresh. Direct open → closed, changes to a closed ticket and a stale version are refused.

**Result:**
- **The chain** is saved, and a fresh read shows CLOSED, version 5 and four `STATUS_CHANGED` events in order.
- **Refusals:** open → closed is `INVALID_TRANSITION`. A stale version is 409 `STALE_VERSION` with `currentVersion`. A status or category change on a closed ticket is `TICKET_CLOSED`. Only the allowed changes wrote audit events.
- **Concurrent saves:** two saves of the same version at once → one 200, one 409.
- **In the browser:** resolve → close (with confirmation) → reload shows the closed state (step 1.9).

**Evidence:** `server/tests/acceptance.test.ts` → "6. statuses and concurrency", [evidence/e2e-run.txt](evidence/e2e-run.txt) step 1.9.

### 7. Reply threading: **Pass**
**Required:** a recognised reply joins its ticket; a different sender isn't injected into the thread; a reply to a closed ticket creates a new linked ticket.

**Result:** `inbound-threading.test.ts`, 11 tests:
- a reply joins the thread, and status and version don't change;
- a RESOLVED ticket isn't reopened;
- a reply to a CLOSED ticket becomes a new OPEN ticket with `parentTicketId`;
- a different sender always gets a separate ticket;
- a similar subject or an unknown In-Reply-To is not enough.

The browser test shows the follow-up ticket linked both ways (step 1.10).

**Evidence:** `server/tests/inbound-threading.test.ts`, [evidence/e2e-run.txt](evidence/e2e-run.txt) step 1.10.

### 8. Draft, approval and worker: **Pass**
**Required:** no outbox item before approval; a double approve gives one item and one mock result; `sent` only after the provider confirms; an unknown result isn't resent automatically.

**Result:**
- **Before approval:** saving a draft creates no outbox item.
- **Same `actionId` repeated** (also concurrently): one message and one outbox item ("…sent several times at once creates exactly one…"); the same id with different content is 409.
- **Double approve:** "a double approve gives exactly one mock result, saved on the message".
- **Sent only on confirmation:** SENT and the provider id are set only after the mock confirms.
- **Unknown or crashed:** provider errors, timeouts and crashed workers end as UNKNOWN and are never resent automatically ("…after the lease it becomes UNKNOWN, never PENDING").
- **In the browser:** a double click on "אישור ושליחה" gives one outbound message, one `REPLY_APPROVED` and one `REPLY_SENT` with `provider: "mock"` (steps 1.7–1.8).

**Evidence:** `server/tests/drafts.test.ts`, `server/tests/outbox-worker.test.ts`, [evidence/e2e-run.txt](evidence/e2e-run.txt), [outbox-recovery.md](outbox-recovery.md).

### 9. AI and sources: **Pass**
**Required:** the category is valid, the summary cites existing messages, and the draft cites existing knowledge-base items. Missing knowledge leads to a clarification. Suggestions aren't sent without approval.

**Result:**
- **Classification:** one of the three categories, with a reason.
- **Summary:** cites only message ids that exist; invented ids → 502.
- **Suggested reply:** cites only the KB items given to the service (KB-LOGIN-01 for login problems). A missing or invented source → 502 `AI_MISSING_SOURCE`. With no match the reply is CLARIFY.
- **No side effects:** running every AI action leaves status, drafts, outbox, audit and users unchanged.
- **Category needs approval:** a category change happens only when the agent approves, and it is audited with `source: AI_SUGGESTION`.
- **In the browser:** suggestion approved, summary shown, KB-LOGIN-01 cited (steps 1.4–1.6).

**Evidence:** `server/tests/ai.test.ts` (18), `server/tests/kb-ai.test.ts` (24), [evidence/e2e-run.txt](evidence/e2e-run.txt).

### 10. Failures and malicious input: **Pass**
**Required:** an AI or mail failure doesn't delete the draft or pretend to succeed, and manual work continues. Customer text doesn't change permissions, and logs expose no secrets.

**Result:**
- **AI failures:** error, timeout or invalid output leave the saved draft exactly as it was.
- **Refused approvals** leave the draft unapproved with its text.
- **Mail failures:** a failed send keeps the reply text and shows FAILED (never SENT).
- **Hebrew messages:** every AI and draft error code has a Hebrew message in the client.
- **Malicious instruction** in a customer message: no role change and no tools run; extra fields from the provider are dropped.
- **Logs:** a password, cookie, bearer token, auth secret, database URL, message and draft bodies and a customer address were planted in real requests, and none appears in any log line.

**Evidence:** `server/tests/logging.test.ts` (12), `server/tests/kb-ai.test.ts`, `server/tests/ai.test.ts`, [logging.md](logging.md).

### 11. Full browser flow: **Pass**
**Required:** Playwright runs the demo flow against an isolated database and services and produces a report with assertions.

**Result:** 12 of 12 steps passed, against `helpdesk_test` and its own server (3100), client (5273) and worker (3200):
- ingest course-login-001, and a second ingest adds nothing;
- the agent opens the ticket and approves the technical-question suggestion;
- summary, and a draft citing KB-LOGIN-01;
- edit and approve the reply, one mock send;
- resolve → close → refresh;
- a customer reply creates a linked open ticket;
- the users page: the admin sees it, the agent doesn't.

A busy test port stops the run with a clear message (checked by holding port 3200). The dev database was unchanged: 3 tickets before and after.

**Evidence:** [evidence/e2e-run.txt](evidence/e2e-run.txt), [e2e.md](e2e.md), HTML report `e2e/playwright-report/index.html` (local), and a trace and screenshot on failure in `e2e/test-results/`.

### 12. Data Grid and reproduction: **Pass**
**Required:** the four database screenshots match the application's actions, and a clean copy can be set up from the README, started and tested.

**Result:**
- **Data Grid screenshots: Pass** (collected by hand by the student on 2026-12-21, on the dev database). All four evidence items match the app's actions: sign-in and sign-out sessions; inbound email and status change; duplicate email and follow-up ticket; draft, approval and sending (mock). Actions, expected and actual results, and 27 screenshots: [evidence/datagrid.md](evidence/datagrid.md).
- **Clean-copy reproduction: Pass** (run on 2026-12-21, commit `96ec9b5`). A fresh clone of `feat/better-auth` in a temporary folder, with a new empty database:
  - **Setup:** `npm install`, both `.env` files copied from the examples, `db:up`, `db:migrate` (7 migrations), `db:seed-admin`, `seed:agent` and `demo:seed` all succeeded.
  - **App and worker:** `npm run dev` answered on 3000 and 5173, and the admin and the agent signed in. A reply was saved, approved and sent by `npm run worker` (mock). This was checked over HTTP, not in a browser.
  - **Tests:** `npm run test:setup`, then `npm test`: 144 of 144 passed. The browser test (`test:e2e`) was not run in the clean copy.
  - **Difference from the README:** to protect the dev data, the clone used its own Compose project, container and volume, and database port 55432 instead of 5432 (a Compose override and the port in the two `.env` files).
  - **README fixes:** the clone command named the branch, because `main` was still Assignment 1 (a plain `git clone` again since the merge into `main`), "Running the app" now includes the worker, and a line saying the worker isn't built was corrected.
  - **Dev data:** the row count and content hash of every table in `helpdesk` and `helpdesk_test` were the same before and after. The temporary container, volume and folder were deleted.
- **Backup and restore: Pass** (run on 2026-12-20). A `pg_dump` of the dev database was restored into a separate scratch database. Every table had the same row count, and the no-delete trigger and all 13 CHECK constraints were present. The scratch database was then dropped (README "Database backup and restore").

**Evidence:** [evidence/datagrid.md](evidence/datagrid.md), [evidence/clean-copy-run.txt](evidence/clean-copy-run.txt), README "Database backup and restore".

## What was tested in mock mode only

Email (`MAIL_MODE=mock`: nothing leaves the machine) and AI (`AI_MODE=mock`: fixed rule-based output). No real mail provider or model was connected or tested.

## Open issues

- **Intermittent test failure:** `outbox-worker.test.ts` → "lists FAILED and UNKNOWN items for admins only".
  - **How often:** it failed in 4 of 12 full-suite runs on 2026-12-20, not counting two runs that overlapped another suite. It never failed when the file runs alone.
  - **What happens:** each time, `GET /api/outbox` in that test hung about 19 s and hit the 20 s test timeout. All the steps before it were fast.
  - **Ruled out so far:** a database lock or long query (`pg_stat_activity` showed none), and slow new connections (300 fresh connections all under 60 ms).
  - **Status:** the cause isn't found. The final run reported above passed 144 of 144. This is not hidden by raising the timeout.
- See also the README "Known issues and incomplete parts".
