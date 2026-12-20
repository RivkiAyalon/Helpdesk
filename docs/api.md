# API contract

The Express server in `server/src` serves everything under `/api`. In development the client reaches it through Vite's proxy, so calls are same-origin: dev at http://localhost:5173/api (server on port 3000), test at http://localhost:5273/api (server on port 3100). The integration tests in `server/tests/*.test.ts` exercise every route listed here.

## Rules for every route

| Rule | Behaviour |
| --- | --- |
| **Authentication** | A Better Auth database session in an HttpOnly, SameSite=Lax cookie. No session or an invalid one → **401**. The user and role are read from the database on each request, so a role change or a deletion applies at once. |
| **Roles** | `ADMIN` and `AGENT`. Admin-only routes return **403** to agents. A role sent by the client (body, query, header) is never used. |
| **Origin (CSRF)** | Every POST, PUT, PATCH and DELETE under `/api`, including `/api/auth/*`, needs `Origin` exactly equal to `CLIENT_ORIGIN`. A foreign or missing `Origin` → **403**, and nothing is written. GET is never checked, and no GET route changes data. |
| **Input** | JSON bodies only. Unknown fields → **400**. Malformed JSON → 400, too large → 413. Unknown or repeated query parameters → 400 rather than being ignored. |
| **Errors** | `{ "error": "<English text>", "code": "<STABLE_CODE>" }`. Clients branch on `code`, never on `error` (the UI maps codes to Hebrew). Unknown `/api` path → JSON 404. Server errors → `500 { "error": "Internal server error." }`, never a stack trace. |
| **Request id** | Every response has `X-Request-Id`. A valid incoming one (8–100 of `A-Z a-z 0-9 . _ -`) is kept. See [logging.md](logging.md). |
| **Responses** | Built from explicit field lists. Never passwords, sessions, tokens or whole database rows. |
| **Concurrency** | Tickets and drafts carry `version`. Send the version you saw; a stale one → **409 `STALE_VERSION`** with nothing written. |

Access by role:

| Area | Admin | Agent | Not signed in |
| --- | --- | --- | --- |
| Tickets, drafts, AI suggestions | ✅ | ✅ | 401 |
| `/api/users` (user management) | ✅ | 403 | 401 |
| `/api/outbox` (failed / unknown sends) | ✅ | 403 | 401 |
| Public sign-up | refused | refused | refused (400, no account) |

## Health and session

| Method and path | Auth | Response |
| --- | --- | --- |
| `GET /api/health` | none | `200 { status: "ok", database: "connected" }` or `503 { status: "error", database: "unreachable" }` |
| `GET /api/me` | any user | `{ user: { id, name, email, role } }` |
| `/api/auth/*` | Better Auth | `POST sign-in/email { email, password }` → 200 plus cookie; wrong email or password → 401 (the same message for both). `POST sign-out` → ends the session. `GET get-session`. `POST sign-up/email` → **400** (sign-up disabled). |

## Tickets (`/api/tickets`, any signed-in user)

### `GET /api/tickets`
Query: `status` (`OPEN`/`RESOLVED`/`CLOSED`), `category` (`GENERAL_QUESTION`/`TECHNICAL_QUESTION`/`REFUND_REQUEST`), `q` (up to 200 characters; case-insensitive search in subject and requester email), `page` (≥ 1, default 1) and `pageSize` (1–50, default 20).

→ `{ tickets: [{ id, subject, requesterEmail, requesterName, status, category, createdAt, updatedAt, assignedTo }], total, page, pageSize, totalPages }`, sorted by `updatedAt` desc, then `id` desc.

Errors: 400 for a bad value, a repeated parameter or `pageSize` > 50.

### `GET /api/tickets/stats`
→ `{ total, byStatus: { OPEN, RESOLVED, CLOSED }, byCategory: { GENERAL_QUESTION, TECHNICAL_QUESTION, REFUND_REQUEST }, recentOpen: [ up to 5 × { id, subject, requesterEmail, category, updatedAt } ] }`. Every key is present (0 when empty). The counts equal the totals of the matching list queries.

### `GET /api/tickets/:id`
→ `{ ticket }`, which includes:
- `id`, `subject`, `requesterEmail`, `requesterName`, `status`, `category`, `aiSummary`, `version`, `createdAt`, `updatedAt`;
- `assignedTo`, and `parentTicket { id, subject }` / `followUps [{ id, subject }]`;
- `messages`, oldest first: `{ id, direction, sender, body, createdAt, author { id, name }, outboxItem: { status, sentAt, updatedAt } | null }`;
- `auditEvents`, oldest first: `{ id, action, details, actorType, actorUser { id, name } | null, createdAt }`.

Errors: 400 for a non-numeric id, 404 if missing.

### `PATCH /api/tickets/:id` (trusted Origin)
Body: `{ version, status?, category?, categorySource?: "AI_SUGGESTION", aiReason? }`, with at least one of `status` and `category`. `categorySource` and `aiReason` are accepted only together with `category`.

Allowed status changes: OPEN → RESOLVED, RESOLVED → OPEN, RESOLVED → CLOSED. **CLOSED is final.**

In one transaction it updates the ticket, adds 1 to `version`, and writes one `STATUS_CHANGED` / `CATEGORY_CHANGED` audit event per changed field (`details: { from, to, source?, aiReason? }`). → `{ ticket }` (as above).

| Code | Status | When |
| --- | --- | --- |
| `STALE_VERSION` | 409 | `version` isn't current (body includes `currentVersion`), or a concurrent save won |
| `TICKET_CLOSED` | 400 | Any change to a closed ticket |
| `INVALID_TRANSITION` | 400 | For example OPEN → CLOSED |
| `NO_CHANGE` | 400 | The values are already set |
| `NOT_FOUND` | 404 | |

## Draft replies (`/api/tickets/:ticketId/drafts`, any signed-in user; writes need the trusted Origin)

| Method and path | Body | Success |
| --- | --- | --- |
| `GET /` | | `{ drafts }`, newest first: `{ id, ticketId, body, status, version, author, approvedBy, approvedAt, messageId, createdAt, updatedAt }` |
| `POST /` | `{ body }` | `201 { draft }`; the author is the signed-in user |
| `PATCH /:draftId` | `{ body, version }` | `{ draft }` with `version + 1` |
| `GET /:draftId/preview` | | `{ preview: { to, toName, subject, body } }`. `to` is the ticket's `requesterEmail`, and `subject` is "Re: …" (never doubled). The server always sets both. |
| `POST /:draftId/approve` | `{ actionId, body }` | `201 { draft, message, outbox, replayed: false }` |

**Approve** takes `actionId`, a client-generated id (8–100 of `A-Z a-z 0-9 _ -`, for example a UUID), and `body`, the exact text that was previewed. In **one transaction** it:
- creates the OUTBOUND/AGENT message;
- marks the draft APPROVED;
- creates **one** PENDING outbox item;
- writes the `REPLY_APPROVED` audit event.

Ticket status and version don't change. Repeating it:
- **Same `actionId`, same content:** `200` with the original result and `replayed: true`. Nothing new is created, even for concurrent requests.
- **Same `actionId`, different content:** `409 ACTION_ID_REUSED`.

| Code | Status | When |
| --- | --- | --- |
| `INVALID_INPUT` | 400 | Empty or too-long body, bad `actionId`, or an extra field such as `to`, `recipient` or `authorId` |
| `TICKET_CLOSED` | 400 | Create, edit or approve on a closed ticket |
| `STALE_VERSION` | 409 | Editing with an old `version` |
| `DRAFT_APPROVED` | 409 | Editing an approved draft |
| `DRAFT_CHANGED` | 409 | The approve `body` ≠ the saved draft (it was edited after preview) |
| `ALREADY_APPROVED` | 409 | Approved before under another `actionId`, or a concurrent approval won |
| `ACTION_ID_REUSED` | 409 | See above |
| `NOT_FOUND` | 404 | Ticket or draft (including a draft of another ticket) |

## AI suggestions (`POST /api/tickets/:ticketId/ai/...`, any signed-in user, trusted Origin)

These routes **never write anything**. Every response includes `provider` and `mock` (true with `AI_MODE=mock`).

| Path | Body | Response |
| --- | --- | --- |
| `classify` | `{}` | `{ category, reason, messageIds }` |
| `summarize` | `{}` | `{ problem: { text, messageIds }, actionsTaken: [...], missingInfo: [...] }` |
| `suggest-reply` | `{}` | `{ kind: "ANSWER" \| "CLARIFY", body, sources: [{ key, version, title, content }] }`. Sources are only knowledge-base articles that were given to the provider; with no match the answer is CLARIFY with no sources. |
| `polish` | `{ draft }` (≤ 20,000 characters) | `{ body }`, keeping every number, date, email, link, KB key and commitment |

**Limits:** the provider sees the newest 20 messages, each up to 2,000 characters, 12,000 characters in total. Each call times out after `AI_TIMEOUT_MS` (default 10 s).

**Errors:**
- `AI_DISABLED` 503 (AI off);
- `AI_TIMEOUT` 504;
- `AI_UNAVAILABLE` 502 (the provider threw);
- `AI_INVALID_OUTPUT` 502 (bad category, empty text, an invented message id, ANSWER without sources, and similar);
- `AI_MISSING_SOURCE` 502 (a cited article or version that wasn't given);
- `AI_CHANGED_FACTS` 502 (polishing dropped a fact);
- `INVALID_INPUT` 400, `NOT_FOUND` 404.

To apply a suggested category, send the normal `PATCH /api/tickets/:id` with `categorySource: "AI_SUGGESTION"`.

## Users (`/api/users`, admins only; writes need the trusted Origin)

| Method and path | Body | Success |
| --- | --- | --- |
| `GET /` | | `{ users: [{ id, name, email, role, createdAt, activeAssignedTickets }] }`, oldest first |
| `POST /` | `{ name, email, password }` | `201 { user }`, always an **AGENT** (user and credential account in one transaction) |
| `PATCH /:id` | `{ name?, email? }` | `{ user }`; the email is trimmed and lower-cased |
| `DELETE /:id` | | `{ deleted: { id, email }, revokedSessions }`; the user's sessions end at once, and their messages and audit events stay with no author |

Errors:
- `INVALID_INPUT` 400 (including any `role` field);
- `EMAIL_TAKEN` 409 (nothing written, even under races);
- `SELF_DELETE` 409, `LAST_ADMIN` 409;
- `HAS_ASSIGNED_TICKETS` 409 (with `assignedTickets`);
- `NOT_FOUND` 404.

## Outbox recovery (`/api/outbox`, admins only; writes need the trusted Origin)

| Method and path | Body | Success |
| --- | --- | --- |
| `GET /?status=FAILED,UNKNOWN` | | `{ items: [{ id, status, attempts, lastError, ticket, message, ... }], counts }`; FAILED and UNKNOWN by default |
| `POST /:id/retry` | `{ expectedStatus }` | `{ item }` back to PENDING (audit `REPLY_RESEND_REQUESTED`). The provider gets the same idempotency key, so an already-delivered email isn't delivered twice. |
| `POST /:id/mark-sent` | `{ expectedStatus, providerMessageId }` | `{ item }` set to SENT without sending (audit `REPLY_MARKED_SENT`) |

Errors: `STATUS_CHANGED` 409 (the status isn't the one the admin saw), `PROVIDER_ID_TAKEN` 409, `INVALID_INPUT` 400, `NOT_FOUND` 404.

## Not HTTP: inbound email and the worker

- **Inbound email** has no webhook yet. `receiveInboundMessage(prisma, email)` in `server/src/inbound.ts` is the single entry point, used by `npm run demo:inbox`, the seed and the tests.
  - Input: `{ provider, messageId, from, fromName?, subject, body, inReplyTo?, references? }`.
  - Result: `{ ticketId, outcome: CREATED | THREADED | FOLLOW_UP | DUPLICATE, created, parentTicketId? }`. It is idempotent on `provider` + `messageId`.
- **The outbox worker** (`npm run worker`) is a separate process. Its only HTTP surface is `GET http://localhost:$WORKER_PORT/health` → `{ status, workerId, mailMode, lastPollAt, totals }`.
