# Outbox worker and recovery

Approved replies wait in the **outbox** until the **worker**, a separate process, sends them. This page explains what each status means, what the worker does on its own, and what an admin does when something goes wrong.

## Running the worker

```bash
npm run worker              # dev database (server/.env), polls every 2 s; Ctrl+C to stop
npm run worker -- --once    # send what is due now, then exit
npm run worker:test         # same against the test database (server/.env.test)
```

- **`MAIL_MODE=mock`** (in `server/.env`) is the only mode. The mock provider sends **no email**; it returns a fake provider id such as `mock-3f2c…`. The worker refuses to start with any other value, or none.
- **Health check:** if `WORKER_PORT` is set (3200 for the test setup), `GET http://localhost:$WORKER_PORT/health` reports the worker id, mode, last poll and totals.
- **Mock test addresses:** the requester's address can make the mock act out problems:
  - `mock-fail…@` → rejected;
  - `mock-retry…@` → temporary failure;
  - `mock-unknown…@` → times out;
  - `mock-lost…@` → delivered, but the answer is lost.

## Statuses

| Status | Meaning | Who moves it on |
| --- | --- | --- |
| `PENDING` | Waiting to be sent (from `nextAttemptAt`) | The worker |
| `SENDING` | A worker claimed it and is calling the provider | The worker; after a crash, the sweep (→ `UNKNOWN`) |
| `SENT` | The provider confirmed it. Its id is saved on the message (`provider`, `externalMessageId`) | Nobody; done |
| `FAILED` | The provider said it was **not** sent (rejected, or a temporary failure 3 times) | An admin |
| `UNKNOWN` | **Nobody knows** whether it was sent | An admin |

## What the worker does on its own

1. **Claim.** It takes one due `PENDING` item, using `FOR UPDATE SKIP LOCKED` so two workers never take the same one. It sets `SENDING`, records `claimedAt`/`claimedBy`, adds 1 to `attempts`, and **commits this before calling the provider**.
2. **Send.** It calls the provider with the item's `actionId` as idempotency key and a 30-second timeout.
3. **Record the answer:**
   - **Sent** → `SENT` with `sentAt`; the provider id is saved on the message; audit `REPLY_SENT`.
   - **Not sent, retryable** (e.g. rate limit) → back to `PENDING` with a backoff of 30 s, then 60 s (`nextAttemptAt`, database clock); audit `REPLY_SEND_RETRY`. On the 3rd attempt → `FAILED`.
   - **Not sent, permanent** → `FAILED` with `lastError`; audit `REPLY_SEND_FAILED`.
   - **Exception or timeout** → `UNKNOWN` with `lastError`; audit `REPLY_SEND_UNKNOWN`. The email may have gone out.
   - **Sent, but saving that failed** → `UNKNOWN`. The error text contains the provider id.
4. **Sweep.** At start-up and on every pass, any `SENDING` item claimed more than **2 minutes** ago is set to `UNKNOWN`, because its worker died mid-send.

**Never resent automatically after a crash.** A crashed send is always `SENDING` → `UNKNOWN`, never back to `PENDING`. `UNKNOWN` and `FAILED` items are never picked up again without an admin. The only automatic retry is the "not sent, try again later" case, where the provider has said nothing went out.

Each pass handles only the items that were due when it started, so one pass never sends the same item twice.

## Recovery (admin)

Open **תור שליחה** in the navbar (`/outbox`, admins only). It lists every `FAILED` and `UNKNOWN` item with its ticket, recipient, author, attempts, error and message text. There are two actions; each one checks the item still has the status you saw (otherwise 409, "the status changed").

### An `UNKNOWN` item

1. **Check the provider first:** its dashboard or logs, searching for the recipient and time. (With the mock there is nothing to check; it never really sends.)
2. **If the email is there** → **סימון כנשלח** (mark as sent). Paste the provider's message id. The item becomes `SENT` and the id is saved on the message. **Nothing is sent.** Audit `REPLY_MARKED_SENT`.
3. **If it isn't there** → **שליחה מחדש** (retry). The item goes back to `PENDING` with `attempts` reset, and the worker sends it again. Audit `REPLY_RESEND_REQUESTED`.

The retry uses the **same idempotency key**, so a provider that honours keys returns the original id instead of sending again. The mock does this, as the `mock-lost` test shows. Still, check first: not every provider honours keys, and keys expire.

### A `FAILED` item

The provider said it was not sent, so a retry can't duplicate it. Fix the cause first (for example, a wrong address on the ticket; temporary outages fix themselves), then **שליחה מחדש**. If the cause isn't fixed, it fails again.

### A stuck `SENDING` item

Wait. The next sweep (within about 2 minutes plus a poll) turns it into `UNKNOWN`, then follow the `UNKNOWN` steps. Don't edit the database by hand.

### Rules

- Recover only through the page or `POST /api/outbox/:id/retry` / `/mark-sent`. **Never change outbox rows, messages or audit events with SQL.**
- Every action is in the ticket's history, with who did it, the previous status and the previous error.

## Limits of the mock

- **Memory only:** the mock keeps idempotency keys in memory. After a worker restart, a retried `mock-lost` item gets a new fake id. Real providers keep keys on their side.
- **No email:** the mock never sends anything. There is no real mail mode yet; adding one means implementing `MailProvider` in `server/src/mail/provider.ts` and allowing its `MAIL_MODE`.
