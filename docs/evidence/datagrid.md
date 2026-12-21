# Data Grid evidence (acceptance check 12)

Collected on **2026-12-21** (13:50–14:13 Israel time) in VS Code with the **Database Client** extension (Data Grid), connected to the **dev** database: PostgreSQL 17 in Docker, `127.0.0.1:5432`, database `helpdesk`, schema `public`. App (`npm run dev`) and outbox worker (`npm run worker`, `MAIL_MODE=mock`) running on branch `feat/better-auth`.

Rules followed: all data is synthetic (`*@example.test`, demo fixtures); every change was made through the app UI or the documented CLI (`demo:inbox`, worker), never by editing tables; session tokens are blurred, password hashes and other secrets are not shown. Times in the grid are stored in UTC (Israel time minus 2 hours).

Screenshots are in [datagrid/](datagrid/).

## 1. Auth tables: sign-in creates a session, sign-out removes it

| | |
|---|---|
| Action | Signed in at `http://localhost:5173/login` as `agent@example.com` (user id `YKlkvYbPAxoQtSC7LFXThG…`), then pressed "התנתקות" (sign out). |
| Expected | Sign-in adds one `sessions` row for the agent; sign-out deletes it. `users`, `accounts` unchanged. |
| Actual | `sessions` total 7 → **8** after sign-in (new row, user agent Mozilla, 2026-12-21 11:53 UTC, agent's userId) → **7** after sign-out (that row gone). **Pass** |
| Screenshots | `1a-before-users.jpg`, `1b-before-accounts.jpg` (password column not shown), `1c-before-sessions.jpg`, `1d-verifications-schema.jpg`, `1e-after-login-sessions.jpg`, `1f-after-logout-sessions.jpg` (token column blurred) |

## 2. Tickets, messages, audit: inbound email, then a status change

| | |
|---|---|
| Action | `npm run demo:inbox -- datagrid-evidence.json` (new synthetic fixture `server/fixtures/inbound/datagrid-evidence.json`, message id `datagrid-evidence-001`). Then in the UI, on ticket #71, "סימון כנפתרה" (mark resolved). |
| Expected | One new ticket, one message, one `TICKET_CREATED`. Status change: status RESOLVED, `version` +1, one `STATUS_CHANGED` with the agent as actor. |
| Actual | Output `Created ticket #71`. tickets 3 → 4 (#71 OPEN, version 1); messages 3 → 4 (#63, `datagrid-evidence-001`, INBOUND, provider `fixture`); audit_events 3 → 4 (#55 `TICKET_CREATED`, ticket 71, SYSTEM). After the status change: #71 **version 1 → 2**, audit_events 4 → 5, new row `STATUS_CHANGED` ticket 71, actorType USER, actor = agent id, details `{"to":"RESOLVED","from":"OPEN"}`. **Pass** |
| Screenshots | `2a-before-tickets.jpg`, `2b-before-messages.jpg`, `2c-before-audit.jpg`, `2d-after-inbox-tickets.jpg`, `2e-after-inbox-messages.jpg`, `2f-after-inbox-audit.jpg`, `2g-before-status-version.jpg`, `2h-after-status-version.jpg`, `2i-after-status-audit.jpg` |

## 3. Duplicate email is ignored; a reply to a closed ticket opens a follow-up

| | |
|---|---|
| Action | Closed ticket #71 in the UI ("סגירת הפנייה" → "כן, לסגור"). Then `npm run demo:inbox -- datagrid-evidence.json` again, then `npm run demo:inbox -- replies/datagrid-evidence-reply.json` (synthetic reply, `In-Reply-To: <datagrid-evidence-001>`). |
| Expected | The repeat creates nothing (still one message with that id). The reply to the closed ticket creates a new ticket with `parentTicketId` = 71. |
| Actual | First run: `DUPLICATE … nothing created. Messages with this id: 1`. Second run: `FOLLOW_UP … created follow-up ticket #72`. messages: one row `datagrid-evidence-001` (no duplicate) plus `datagrid-evidence-reply-001`; tickets: #71 CLOSED (version 3), new **#72 with parentTicketId 71**. **Pass** |
| Screenshots | `3a-before-tickets-71-closed.jpg`, `3b-after-duplicate-and-reply-messages.jpg`, `3c-after-followup-tickets-parent.jpg` |

## 4. Drafts and outbox: save, approve, send

| | |
|---|---|
| Action | On ticket #72, wrote a reply and pressed "שמירת טיוטה" (save draft). Stopped the worker, opened the preview and pressed "אישור ושליחה" (approve). Started the worker again. |
| Expected | Save: one `drafts` row, no `outbox` row. Approve: draft APPROVED, one outbound message, exactly **one** outbox row PENDING. After the worker: outbox SENT, and the message gets `provider` and `externalMessageId`. |
| Actual | drafts 0 → 1 (status DRAFT, author = agent), outbox stays **0**. After approve: draft APPROVED (approvedBy = agent, messageId 65); outbox **1 row, PENDING**, attempts 0, sentAt NULL; message #65 OUTBOUND with externalMessageId and provider NULL. After the worker: outbox **SENT**, attempts 1, sentAt 2026-12-21 12:10:35 UTC; message #65 provider **`mock`**, externalMessageId **`mock-c06c64ff-7126-48e2-ad52-05ea87d52f87`**. No real email was sent (mock mode). **Pass** |
| Screenshots | `4a-before-drafts.jpg`, `4b-before-outbox.jpg`, `4c-after-save-drafts.jpg`, `4d-after-save-outbox-empty.jpg`, `4e-after-approve-outbox-pending.jpg`, `4f-after-approve-drafts-approved.jpg`, `4g-after-approve-messages-no-external-id.jpg`, `4h-after-worker-outbox-sent.jpg`, `4i-after-worker-message-provider.jpg` |

## Notes

- The worker was stopped only between approve and send, so the PENDING state could be captured (it polls every 2 seconds).
- Audit event ids are not contiguous (e.g. 5, 6, 7, 55): ids are taken from a sequence, and earlier events were removed once by an agent mistake that is documented in the agent-review notes. Nothing was deleted during this evidence run.
- Tickets #71 and #72 and their messages stay in the dev database (tickets can't be deleted by design).
