# Audit events and technical logs

The app keeps two separate kinds of record. Don't mix them.

| | Business audit events | Technical logs |
| --- | --- | --- |
| What | Who did what to a ticket: created, status/category changed (and whether via an AI suggestion), reply approved, sent, failed, recovered | Requests, actions, timings, results, errors |
| Where | `audit_events` table; shown as the ticket's history ("היסטוריה") | JSON lines on stdout, from the server and the worker |
| Kept | Forever (append-only; never deleted or edited) | As long as the log system keeps them; may be rotated or dropped |
| Audience | Agents, admins, the course staff | Developers and operators |
| Written by | The code that makes the change, in the same transaction | `server/src/log.ts` (`log.info` / `warn` / `error`) |

An AI call, a page load or a rejected request is **not** a business event, so it writes no audit row. A business change is logged technically too, but only with ids and a result. The audit row is the record of truth.

## Log format

One JSON object per line:

```json
{"ts":"2026-12-20T20:11:43.622Z","level":"info","service":"server","event":"http_request","requestId":"live-check-12345","action":"GET /api/health","status":200,"durationMs":290.2,"result":"ok"}
```

Common fields:
- `ts`, `level` (debug / info / warn / error), `service` (`server` or `worker`) and `event`;
- `requestId`, `ticketId`, `userId`, `action`, `durationMs`, `result`.

| Event | When | Main fields |
| --- | --- | --- |
| `http_request` | Every request, when the response ends | `action` = method + route with ids replaced (`PATCH /api/tickets/:id`), `status`, `result` (`ok` / `rejected` / `error`) |
| `ai_action` | Each AI call | `action` (`ai_classify`, `ai_summarize`, `ai_suggest_reply`, `ai_polish`), `result` (`ok` or an `AI_*` code), `provider`, `sources` (KB keys and versions) |
| `ai_provider_error` | The provider threw | `errorName` and stack frames only (no message) |
| `draft_action` | Draft list / create / update / preview / approve | `draftId`, `result` (`ok`, `created`, `replayed` or the error code) |
| `ticket_action` | Status or category change | `fields` changed, `viaAI`, `result` |
| `inbound_receive` | Each inbound email | `ticketId`, `parentTicketId`, `provider`, `result` (`CREATED` / `THREADED` / `FOLLOW_UP` / `DUPLICATE`) |
| `outbox_send` (worker) | Each send attempt | `outboxId`, `attempt`, `provider`, `result` (`sent` / `failed` / `retry` / `unknown`) |
| `outbox_sweep` (worker) | Stale SENDING items became UNKNOWN | `count`, `outboxIds` |
| `worker_*`, `server_start`, `unhandled_error`, `health_check_failed` | Lifecycle and errors | |

**Request ids:** every response has an `X-Request-Id` header. A client may send its own (8–100 characters from `A-Z a-z 0-9 . _ -`) to follow a request through the logs; anything else is replaced with a new UUID.

**Levels:** `LOG_LEVEL` = `debug` / `info` (default) / `warn` / `error` / `silent`. Under Vitest the default is `silent` on stdout; tests read the lines through `captureLogs()`.

## What is never logged

- Passwords, the auth secret, the Google client secret, the database URL or its password, session cookies, `Authorization` headers and tokens.
- Message bodies, draft text, reply suggestions, prompts, AI outputs and reasons, subjects, and customer email addresses.
- Query strings (searches can contain personal data) and request or response bodies.

How the logger enforces this (`server/src/log.ts`):
- **Fields:** only the fields a call passes are logged. Keys such as `password`, `token`, `cookie`, `authorization`, `session`, `body`, `content`, `draft`, `text`, `subject` and `reason` are replaced with `[REDACTED]` at any depth.
- **Secret values:** every string is scrubbed of the secret values in the environment (longest first) and of `session_token=…` / `Bearer …`, then cut to 300 characters.
- **Error messages:** left out when they may echo data. That means Prisma errors, AI-provider errors and inbound-email errors; for those only the name, code and stack frames are logged.

`server/tests/logging.test.ts` plants a password, a session cookie, a bearer token, the auth secret, the database URL, a customer body, a draft body and a customer address into real requests, AI calls, an approval and a worker send. It then checks that none of them appears in any captured line.

## Failures keep the work

When an action fails, the agent's text is never lost, and the page shows a Hebrew message:

| Failure | What happens |
| --- | --- |
| AI call fails (off, timeout, provider error, invalid output, missing source, changed facts) | The editor text and the saved draft are untouched; the message ends with "אפשר להמשיך לעבוד ידנית" |
| Approval refused (draft changed, already approved, closed ticket, stale version) | The draft stays unapproved with its text; a specific Hebrew message |
| Approval with no answer (network error or 5xx) | The text stays; clicking again reuses the same action id, so it can't send twice |
| Send fails in the worker (rejected, unknown) | The reply text stays on the message; the ticket shows "השליחה נכשלה" / "לא ידוע אם נשלחה", and an admin recovers it on "תור שליחה" |

The logging tests check that the draft survives each kind of failure, and that every error code the AI and draft routes return has a Hebrew message in the client code.
