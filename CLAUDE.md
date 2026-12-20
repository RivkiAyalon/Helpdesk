# CLAUDE.md

AI-powered support ticket management system. Support emails become tickets; AI classifies, summarizes and suggests replies; agents handle the rest.

## Source of truth

- `project-scope.md`: the project scope (features, ticket statuses, categories, roles). Follow it over any other document.
- `tech-stack.md`: chosen technologies.
- `implementation-plan.md`: phased task list. Tick a task (`[x]`) only after verifying it works.

## Project structure

npm workspaces monorepo:

```
.
├── client/                  React 19 + TypeScript + Vite
│   ├── src/main.tsx         Entry: BrowserRouter + Tailwind CSS import
│   ├── src/App.tsx          Route table (React Router, declarative mode); all routes inside Layout
│   ├── src/components/      Layout.tsx: nav bar ("מוקד התמיכה" home link, "פניות", "משתמשים" for admins, user name, "התנתקות") and <Outlet />; RequireAuth.tsx and RequireAdmin.tsx route guards
│   ├── src/lib/auth-client.ts Better Auth React client (authClient.useSession, signIn, signOut)
│   ├── src/lib/api.ts       apiGet, apiSend, ApiError (status + code) and the useApi hook (loading / error / ready, setData)
│   ├── src/lib/tickets.ts   Ticket API types, Hebrew labels, formatDate, errorMessage
│   ├── src/pages/           One component per page (HomePage = dashboard, TicketsPage, TicketDetailsPage, UsersPage, ...)
│   └── vite.config.ts       Tailwind plugin; dev: port 5173, /api → :3000; `--mode test`: CLIENT_PORT / API_URL from server/.env.test
├── server/                  Express 5 + TypeScript (ESM, run with tsx)
│   ├── src/env.ts           Loads server/.env, or server/.env.test in test mode, and guards the test database
│   ├── src/log.ts           Structured JSON logs (log.info/warn/error), redaction, request ids; see docs/logging.md
│   ├── src/app.ts           Express app: /api/health, /api/me, and the users and tickets routers (no listen)
│   ├── src/index.ts         Starts the app on PORT
│   ├── src/routes/tickets.ts /api/tickets: list, stats, details, PATCH (requireAuth)
│   ├── src/routes/users.ts  /api/users: list, create agent, edit, delete (requireAuth + requireAdmin)
│   ├── src/routes/drafts.ts /api/tickets/:ticketId/drafts: draft replies, preview, idempotent approve (requireAuth)
│   ├── src/routes/outbox.ts /api/outbox: admin list of FAILED/UNKNOWN sends, retry, mark-sent
│   ├── src/routes/ai.ts     /api/tickets/:ticketId/ai: classify, summarize, suggest-reply, polish (suggestions only)
│   ├── src/ai/              provider.ts (AIProvider + mock), service.ts (limits, timeout, output validation)
│   ├── src/worker.ts        Outbox worker entry (npm run worker); logic in src/outbox/worker.ts, providers in src/mail/provider.ts
│   ├── src/middleware/auth.ts requireAuth, requireAdmin, requireTrustedOrigin
│   ├── src/db.ts            Shared PrismaClient (PrismaPg driver adapter)
│   ├── src/auth.ts          Better Auth config (email/password, optional Google, roles, DB sessions)
│   ├── src/users.ts         createUserWithPassword (the only way accounts are created), deleteUserChecked, input checks
│   ├── src/inbound.ts       receiveInboundMessage: inbound email → ticket + message + audit event
│   ├── src/demo-data.ts     seedDemoData, fixture loader, ticketCounts
│   ├── src/scripts/         One-off scripts (prisma-test, seed-admin, seed-agent, create-user, demo-inbox, demo-seed)
│   ├── fixtures/inbound/    Demo inbound emails (JSON), provider "fixture"
│   ├── fixtures/kb/         Knowledge-base articles (JSON: key, version, title, content, category, keywords)
│   ├── src/kb.ts            KB loading, seeding (missing keys only) and keyword retrieval
│   ├── src/generated/prisma Generated Prisma client (gitignored, do not edit)
│   ├── prisma/schema.prisma Database schema
│   ├── prisma/migrations/   SQL migrations (committed)
│   ├── tests/               Vitest + Supertest integration tests (test database only)
│   ├── vitest.config.ts     Vitest config (one file at a time, HELPDESK_ENV=test)
│   ├── prisma.config.ts     Prisma 7 config: schema path, DATABASE_URL
│   ├── .env                 Local dev secrets (gitignored); copy from .env.example
│   └── .env.test            Local test settings (gitignored); copy from .env.test.example
├── e2e/                     Playwright browser test (own package.json with type: module; not a workspace): playwright.config.ts, test-env.ts, check-ports.ts, tests/full-flow.spec.ts; see docs/e2e.md
├── compose.yaml             PostgreSQL 17 for local development
└── package.json             Workspace root scripts
```

The `app/`, Gradle files and `.idea/` are a leftover Android Studio template; they are gitignored and not part of this app.

## Commands

Run from the repo root:

| Command | What it does |
| --- | --- |
| `npm install` | Install all workspaces; also runs `prisma generate` |
| `npm run db:up` | Start PostgreSQL in Docker (`docker compose up -d`) |
| `npm run db:down` | Stop PostgreSQL (data is kept in the `pgdata` volume) |
| `npm run dev` | Run server (port 3000) and client (port 5173) together |
| `npm run build` | Type-check and build server and client |
| `npm run db:migrate` | Create and apply a migration after editing `schema.prisma` |
| `npm run db:generate` | Regenerate the Prisma client |
| `npm run db:test` | Database test: creates a ticket + message + audit event in one transaction, checks atomicity, the DB rules and the user deletion rules, all in rolled-back transactions (leaves no data) |
| `npm run db:seed-admin` | Create the first admin from `ADMIN_*` vars in `server/.env` (idempotent) |
| `npm run seed:agent` | Create the demo agent from `SEED_AGENT_*` vars in `server/.env` (idempotent: never changes an existing user's password or role) |
| `npm run demo:inbox [-- <file.json>]` | Receive one fixture email (default `course-login.json`) through `receiveInboundMessage`; re-running creates nothing |
| `npm run demo:seed` | Insert the missing demo tickets (2 open, 1 resolved); never changes existing tickets |
| `npm run user:create -- --email <e> --password <p> --name "<n>" [--role AGENT|ADMIN]` | Create a login account from the command line (admins can also do this on the Users page) |
| `npm run typecheck -w server` | Type-check the server |
| `npm run test:setup` | Create `helpdesk_test` if missing, apply migrations, add seed users and demo tickets (test DB only; refuses the dev DB; never resets) |
| `npm test` | Run the Vitest + Supertest integration tests against the test database |
| `npm run dev:test` | Run server and client against the test database on the test ports (3100 / 5273) |
| `npm run test:e2e` | Playwright browser test of the full flow: checks that 3100 / 5273 / 3200 are free, starts its own test server, client and worker, uses installed Chrome; HTML report in `e2e/playwright-report`, trace and screenshot on failure in `e2e/test-results` (`test:e2e:report` opens it) |
| `npm run worker [-- --once]` | Outbox worker (separate process) on the dev database; `MAIL_MODE=mock` only, which sends nothing. `worker:test` uses the test database (health on `WORKER_PORT` 3200) |

## Conventions and gotchas

- Prisma 7: `prisma migrate dev` does **not** regenerate the client. Run `npm run db:generate` after schema changes.
- Migrations must never reset the dev database. `migrate dev` refuses to run non-interactively (e.g. from Claude Code) when it has a data warning. Instead: `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script > prisma/migrations/<timestamp>_<name>/migration.sql`, review and hand-edit it (use `RENAME COLUMN` rather than drop + add), then `npx prisma migrate deploy` and `npm run db:generate`. Running the same diff again should print "empty migration" (no drift).
- Prisma can't express CHECK constraints or triggers, so they live only in migration SQL (see Data model). Prisma ignores them in diffs, so they don't cause drift, but don't remove them when editing a migration.
- Server is ESM with `module: NodeNext`: relative imports need the `.js` extension (`./db.js`).
- Import the Prisma client from `./generated/prisma/client.js`, via the shared `prisma` export in `src/db.ts`.
- Enum values in the schema are UPPER_SNAKE (`OPEN`, `REFUND_REQUEST`, `ADMIN`).
- React Router is v8 in declarative mode: import from `react-router` (not `react-router-dom`).
- Tailwind CSS v4: no `tailwind.config.js`; configured via `@tailwindcss/vite` and `@import "tailwindcss"` in `src/index.css`.
- Forms use React Hook Form with Zod: define a `z.object` schema, `useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) })`, `noValidate` on the `<form>`, and server errors via `setError('root.server', …)`. See `LoginPage.tsx`.
- Never commit `.env` files. Add new variables to `server/.env.example` (and `server/.env.test.example` if tests need them).
- **Audit events vs logs** (`docs/logging.md`): business changes are `audit_events` rows, written in the same transaction as the change and shown as ticket history. Technical facts (requests, timings, results, errors) go to `log.*` from `src/log.ts`, never to `audit_events`. Don't write audit rows for AI calls, page loads or rejected requests.
- **Logging rules:** use `log.info/warn/error(event, fields)`, never `console.*`. Log ids, enums, counts, durations and result codes. **Never** log secrets, cookies, headers, query strings, message, draft or AI text, subjects or email addresses. `sanitize` redacts sensitive keys and scrubs secret values anyway, but don't rely on it. For errors use `errorFields(error)`; pass `{ message: false }` when the error may echo customer text (AI, inbound). Every request already gets `req.requestId` and an `http_request` line; include `requestId` and `ticketId` in action logs. Tests capture logs with `captureLogs()` (`server/tests/logging.test.ts`).
- Load env with `import "./env.js"` (or `"../env.js"`), never `import "dotenv/config"`: `db.ts` and `auth.ts` already import it, so the Prisma client and Better Auth always see the right file.

## Tests and the test database

- **The test database is `helpdesk_test`**, on the same local PostgreSQL. It's configured in `server/.env.test` (copied from `.env.test.example`). Test ports: server **3100**, client **5273**, worker **3200** (health check), with `API_URL` = the test server and `CLIENT_ORIGIN` = the test client.
- **Test mode** is on when `HELPDESK_ENV=test` (in `.env.test`, loaded with `tsx --env-file=.env.test`) or under Vitest. Then `src/env.ts` loads only `.env.test` and calls `assertSafeTestDatabase`: it **stops the process** unless the database name ends in `_test` and differs from `DATABASE_URL` in `server/.env`. Don't bypass or weaken this check.
- `npm run test:setup` (`src/scripts/test-setup.ts`) creates the database through the `postgres` maintenance database, runs `prisma migrate deploy` with the test URL, then adds the `.env.test` seed users and `seedDemoData` (missing rows only). It never resets or truncates, not even the test database.
- `npm test` runs `vitest run` in `server/`. Tests live in `server/tests/*.test.ts`, import `app` from `src/app.ts` and drive it with Supertest. Send `Origin: process.env.CLIENT_ORIGIN` on sign-in and other writes, and use `request.agent(app)` to keep the session cookie. Test files run one at a time (shared database).
- `tests/authz.test.ts` holds the negative authorization tests (401 / 403 / forged role / bad session / Origin / sign-up / deleted user). Add a case there for every new route or role rule. The audit behind them is in `docs/permissions-audit.md`.
- **The dev database is never used by tests and never reset or cleaned.** Tests that change data should create their own rows (unique emails or subjects) or use a rolled-back transaction, and should sign out the sessions they create.
- **Browser test** (`docs/e2e.md`): reads only `server/.env.test` (`e2e/test-env.ts` refuses dev database or ports, needs mock mail and AI). It never reuses running services, and fails if a test port is busy. Email goes in through `server/src/scripts/e2e-inbox.ts` (test mode only). Each run uses its own copy of course-login-001 (message id with a run suffix), because tickets can't be deleted; a run adds 2 tickets to `helpdesk_test`. Locate elements by role, label and Hebrew text or `data-reply-status` / `data-kb-sources`; when UI text changes, update the spec.
- `npm run db:test` is older: it runs against the **dev** database, but only inside rolled-back transactions.
- **Never delete audit events, and never reset or restore dev data with SQL** (no UPDATE/DELETE to undo test changes). Test changes the app can undo through its own API or UI (e.g. create a test agent, then delete it with `DELETE /api/users/:id`). Test anything irreversible (closing a ticket, an assigned ticket blocking a deletion) inside a transaction that is rolled back, as `src/scripts/prisma-test.ts` does. If a test would leave permanent changes, ask first. Read-only SQL is fine.

## Data model

Schema in `server/prisma/schema.prisma`; values come from `project-scope.md`.

- **Ticket**: `subject`, `requesterEmail`, `requesterName?`, `status` (`OPEN`/`RESOLVED`/`CLOSED`, default `OPEN`), `category` (`GENERAL_QUESTION`/`TECHNICAL_QUESTION`/`REFUND_REQUEST`, default `GENERAL_QUESTION`), `aiSummary?`, `assignedToId?`, `version` (starts at 1), `parentTicketId?` (self relation `parentTicket` / `followUps` for follow-ups), `createdAt`, `updatedAt`.
- **Message**: `ticketId`, `direction` (`INBOUND`/`OUTBOUND`), `sender` (`CUSTOMER`/`AGENT`/`AI`), `authorId?` (agent), `body`, `provider?` + `externalMessageId?` (unique together), `createdAt`.
- **AuditEvent**: `action` (`TICKET_CREATED`, `STATUS_CHANGED`, `CATEGORY_CHANGED`, ...), `details?` (JSON, e.g. `{ "from": "OPEN", "to": "RESOLVED" }`), `ticketId`, `actorType` (`USER`/`SYSTEM`), `actorUserId?`, `createdAt`. Append-only: never update or delete rows. When adding an action, also add its Hebrew text to `actionLabel` in `client/src/lib/tickets.ts`.

Rules enforced by the database (migration `20261220160000_tickets_messages_audit`):
- **Tickets are never deleted.** A trigger rejects `DELETE` on `tickets`, and messages and audit events reference tickets with `ON DELETE RESTRICT`. Close tickets instead. Tests must clean up by rolling back a transaction (see `src/scripts/prisma-test.ts`).
- **Inbound messages need `provider` and `externalMessageId`** (CHECK). Outbound messages leave them null until sent, then set them. The unique index ignores NULLs, so pending messages don't collide. Use the pair to ignore duplicate webhooks.
- **SYSTEM audit events have no `actorUserId`** (CHECK). USER events point at a staff user. If that user is deleted, `actorUserId` becomes null.
- A ticket can't be its own parent (CHECK), and `version >= 1`.
- **Draft** (`drafts`): `ticketId`, `body`, `status` (`DRAFT`/`APPROVED`), `version`, `authorId?`, `approvedById?`, `approvedAt?`, `messageId?` (unique). CHECK: approved ⇔ `messageId` and `approvedAt` set; the body isn't blank. There's no recipient column on purpose.
- **KnowledgeBaseArticle** (`knowledge_base_articles`): `key` (unique, CHECK `^KB-[A-Z0-9]+-[0-9]{2,}# CLAUDE.md

AI-powered support ticket management system. Support emails become tickets; AI classifies, summarizes and suggests replies; agents handle the rest.

## Source of truth

- `project-scope.md`: the project scope (features, ticket statuses, categories, roles). Follow it over any other document.
- `tech-stack.md`: chosen technologies.
- `implementation-plan.md`: phased task list. Tick a task (`[x]`) only after verifying it works.

## Project structure

npm workspaces monorepo:

```
.
├── client/                  React 19 + TypeScript + Vite
│   ├── src/main.tsx         Entry: BrowserRouter + Tailwind CSS import
│   ├── src/App.tsx          Route table (React Router, declarative mode); all routes inside Layout
│   ├── src/components/      Layout.tsx: nav bar ("מוקד התמיכה" home link, "פניות", "משתמשים" for admins, user name, "התנתקות") and <Outlet />; RequireAuth.tsx and RequireAdmin.tsx route guards
│   ├── src/lib/auth-client.ts Better Auth React client (authClient.useSession, signIn, signOut)
│   ├── src/lib/api.ts       apiGet, apiSend, ApiError (status + code) and the useApi hook (loading / error / ready, setData)
│   ├── src/lib/tickets.ts   Ticket API types, Hebrew labels, formatDate, errorMessage
│   ├── src/pages/           One component per page (HomePage = dashboard, TicketsPage, TicketDetailsPage, UsersPage, ...)
│   └── vite.config.ts       Tailwind plugin; dev: port 5173, /api → :3000; `--mode test`: CLIENT_PORT / API_URL from server/.env.test
├── server/                  Express 5 + TypeScript (ESM, run with tsx)
│   ├── src/env.ts           Loads server/.env, or server/.env.test in test mode, and guards the test database
│   ├── src/app.ts           Express app: /api/health, /api/me, and the users and tickets routers (no listen)
│   ├── src/index.ts         Starts the app on PORT
│   ├── src/routes/tickets.ts /api/tickets: list, stats, details, PATCH (requireAuth)
│   ├── src/routes/users.ts  /api/users: list, create agent, edit, delete (requireAuth + requireAdmin)
│   ├── src/routes/drafts.ts /api/tickets/:ticketId/drafts: draft replies, preview, idempotent approve (requireAuth)
│   ├── src/routes/outbox.ts /api/outbox: admin list of FAILED/UNKNOWN sends, retry, mark-sent
│   ├── src/routes/ai.ts     /api/tickets/:ticketId/ai: classify, summarize, suggest-reply, polish (suggestions only)
│   ├── src/ai/              provider.ts (AIProvider + mock), service.ts (limits, timeout, output validation)
│   ├── src/worker.ts        Outbox worker entry (npm run worker); logic in src/outbox/worker.ts, providers in src/mail/provider.ts
│   ├── src/middleware/auth.ts requireAuth, requireAdmin, requireTrustedOrigin
│   ├── src/db.ts            Shared PrismaClient (PrismaPg driver adapter)
│   ├── src/auth.ts          Better Auth config (email/password, optional Google, roles, DB sessions)
│   ├── src/users.ts         createUserWithPassword (the only way accounts are created), deleteUserChecked, input checks
│   ├── src/inbound.ts       receiveInboundMessage: inbound email → ticket + message + audit event
│   ├── src/demo-data.ts     seedDemoData, fixture loader, ticketCounts
│   ├── src/scripts/         One-off scripts (prisma-test, seed-admin, seed-agent, create-user, demo-inbox, demo-seed)
│   ├── fixtures/inbound/    Demo inbound emails (JSON), provider "fixture"
│   ├── fixtures/kb/         Knowledge-base articles (JSON: key, version, title, content, category, keywords)
│   ├── src/kb.ts            KB loading, seeding (missing keys only) and keyword retrieval
│   ├── src/generated/prisma Generated Prisma client (gitignored, do not edit)
│   ├── prisma/schema.prisma Database schema
│   ├── prisma/migrations/   SQL migrations (committed)
│   ├── tests/               Vitest + Supertest integration tests (test database only)
│   ├── vitest.config.ts     Vitest config (one file at a time, HELPDESK_ENV=test)
│   ├── prisma.config.ts     Prisma 7 config: schema path, DATABASE_URL
│   ├── .env                 Local dev secrets (gitignored); copy from .env.example
│   └── .env.test            Local test settings (gitignored); copy from .env.test.example
├── compose.yaml             PostgreSQL 17 for local development
└── package.json             Workspace root scripts
```

The `app/`, Gradle files and `.idea/` are a leftover Android Studio template; they are gitignored and not part of this app.

## Commands

Run from the repo root:

| Command | What it does |
| --- | --- |
| `npm install` | Install all workspaces; also runs `prisma generate` |
| `npm run db:up` | Start PostgreSQL in Docker (`docker compose up -d`) |
| `npm run db:down` | Stop PostgreSQL (data is kept in the `pgdata` volume) |
| `npm run dev` | Run server (port 3000) and client (port 5173) together |
| `npm run build` | Type-check and build server and client |
| `npm run db:migrate` | Create and apply a migration after editing `schema.prisma` |
| `npm run db:generate` | Regenerate the Prisma client |
| `npm run db:test` | Database test: creates a ticket + message + audit event in one transaction, checks atomicity, the DB rules and the user deletion rules, all in rolled-back transactions (leaves no data) |
| `npm run db:seed-admin` | Create the first admin from `ADMIN_*` vars in `server/.env` (idempotent) |
| `npm run seed:agent` | Create the demo agent from `SEED_AGENT_*` vars in `server/.env` (idempotent: never changes an existing user's password or role) |
| `npm run demo:inbox [-- <file.json>]` | Receive one fixture email (default `course-login.json`) through `receiveInboundMessage`; re-running creates nothing |
| `npm run demo:seed` | Insert the missing demo tickets (2 open, 1 resolved); never changes existing tickets |
| `npm run user:create -- --email <e> --password <p> --name "<n>" [--role AGENT|ADMIN]` | Create a login account from the command line (admins can also do this on the Users page) |
| `npm run typecheck -w server` | Type-check the server |
| `npm run test:setup` | Create `helpdesk_test` if missing, apply migrations, add seed users and demo tickets (test DB only; refuses the dev DB; never resets) |
| `npm test` | Run the Vitest + Supertest integration tests against the test database |
| `npm run dev:test` | Run server and client against the test database on the test ports (3100 / 5273) |
| `npm run worker [-- --once]` | Outbox worker (separate process) on the dev database; `MAIL_MODE=mock` only, which sends nothing. `worker:test` uses the test database (health on `WORKER_PORT` 3200) |

## Conventions and gotchas

- Prisma 7: `prisma migrate dev` does **not** regenerate the client. Run `npm run db:generate` after schema changes.
- Migrations must never reset the dev database. `migrate dev` refuses to run non-interactively (e.g. from Claude Code) when it has a data warning. Instead: `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script > prisma/migrations/<timestamp>_<name>/migration.sql`, review and hand-edit it (use `RENAME COLUMN` rather than drop + add), then `npx prisma migrate deploy` and `npm run db:generate`. Running the same diff again should print "empty migration" (no drift).
- Prisma can't express CHECK constraints or triggers, so they live only in migration SQL (see Data model). Prisma ignores them in diffs, so they don't cause drift, but don't remove them when editing a migration.
- Server is ESM with `module: NodeNext`: relative imports need the `.js` extension (`./db.js`).
- Import the Prisma client from `./generated/prisma/client.js`, via the shared `prisma` export in `src/db.ts`.
- Enum values in the schema are UPPER_SNAKE (`OPEN`, `REFUND_REQUEST`, `ADMIN`).
- React Router is v8 in declarative mode: import from `react-router` (not `react-router-dom`).
- Tailwind CSS v4: no `tailwind.config.js`; configured via `@tailwindcss/vite` and `@import "tailwindcss"` in `src/index.css`.
- Forms use React Hook Form with Zod: define a `z.object` schema, `useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) })`, `noValidate` on the `<form>`, and server errors via `setError('root.server', …)`. See `LoginPage.tsx`.
- Never commit `.env` files. Add new variables to `server/.env.example` (and `server/.env.test.example` if tests need them).
- Load env with `import "./env.js"` (or `"../env.js"`), never `import "dotenv/config"`: `db.ts` and `auth.ts` already import it, so the Prisma client and Better Auth always see the right file.

## Tests and the test database

- **The test database is `helpdesk_test`**, on the same local PostgreSQL. It's configured in `server/.env.test` (copied from `.env.test.example`). Test ports: server **3100**, client **5273**, worker **3200** (reserved), with `API_URL` = the test server and `CLIENT_ORIGIN` = the test client.
- **Test mode** is on when `HELPDESK_ENV=test` (in `.env.test`, loaded with `tsx --env-file=.env.test`) or under Vitest. Then `src/env.ts` loads only `.env.test` and calls `assertSafeTestDatabase`: it **stops the process** unless the database name ends in `_test` and differs from `DATABASE_URL` in `server/.env`. Don't bypass or weaken this check.
- `npm run test:setup` (`src/scripts/test-setup.ts`) creates the database through the `postgres` maintenance database, runs `prisma migrate deploy` with the test URL, then adds the `.env.test` seed users and `seedDemoData` (missing rows only). It never resets or truncates, not even the test database.
- `npm test` runs `vitest run` in `server/`. Tests live in `server/tests/*.test.ts`, import `app` from `src/app.ts` and drive it with Supertest. Send `Origin: process.env.CLIENT_ORIGIN` on sign-in and other writes, and use `request.agent(app)` to keep the session cookie. Test files run one at a time (shared database).
- `tests/authz.test.ts` holds the negative authorization tests (401 / 403 / forged role / bad session / Origin / sign-up / deleted user). Add a case there for every new route or role rule. The audit behind them is in `docs/permissions-audit.md`.
- **The dev database is never used by tests and never reset or cleaned.** Tests that change data should create their own rows (unique emails or subjects) or use a rolled-back transaction, and should sign out the sessions they create.
- `npm run db:test` is older: it runs against the **dev** database, but only inside rolled-back transactions.
- **Never delete audit events, and never reset or restore dev data with SQL** (no UPDATE/DELETE to undo test changes). Test changes the app can undo through its own API or UI (e.g. create a test agent, then delete it with `DELETE /api/users/:id`). Test anything irreversible (closing a ticket, an assigned ticket blocking a deletion) inside a transaction that is rolled back, as `src/scripts/prisma-test.ts` does. If a test would leave permanent changes, ask first. Read-only SQL is fine.

## Data model

Schema in `server/prisma/schema.prisma`; values come from `project-scope.md`.

- **Ticket**: `subject`, `requesterEmail`, `requesterName?`, `status` (`OPEN`/`RESOLVED`/`CLOSED`, default `OPEN`), `category` (`GENERAL_QUESTION`/`TECHNICAL_QUESTION`/`REFUND_REQUEST`, default `GENERAL_QUESTION`), `aiSummary?`, `assignedToId?`, `version` (starts at 1), `parentTicketId?` (self relation `parentTicket` / `followUps` for follow-ups), `createdAt`, `updatedAt`.
- **Message**: `ticketId`, `direction` (`INBOUND`/`OUTBOUND`), `sender` (`CUSTOMER`/`AGENT`/`AI`), `authorId?` (agent), `body`, `provider?` + `externalMessageId?` (unique together), `createdAt`.
- **AuditEvent**: `action` (`TICKET_CREATED`, `STATUS_CHANGED`, `CATEGORY_CHANGED`, ...), `details?` (JSON, e.g. `{ "from": "OPEN", "to": "RESOLVED" }`), `ticketId`, `actorType` (`USER`/`SYSTEM`), `actorUserId?`, `createdAt`. Append-only: never update or delete rows. When adding an action, also add its Hebrew text to `actionLabel` in `client/src/lib/tickets.ts`.

Rules enforced by the database (migration `20261220160000_tickets_messages_audit`):
- **Tickets are never deleted.** A trigger rejects `DELETE` on `tickets`, and messages and audit events reference tickets with `ON DELETE RESTRICT`. Close tickets instead. Tests must clean up by rolling back a transaction (see `src/scripts/prisma-test.ts`).
- **Inbound messages need `provider` and `externalMessageId`** (CHECK). Outbound messages leave them null until sent, then set them. The unique index ignores NULLs, so pending messages don't collide. Use the pair to ignore duplicate webhooks.
- **SYSTEM audit events have no `actorUserId`** (CHECK). USER events point at a staff user. If that user is deleted, `actorUserId` becomes null.
- A ticket can't be its own parent (CHECK), and `version >= 1`.
- **Draft** (`drafts`): `ticketId`, `body`, `status` (`DRAFT`/`APPROVED`), `version`, `authorId?`, `approvedById?`, `approvedAt?`, `messageId?` (unique). CHECK: approved ⇔ `messageId` and `approvedAt` set; the body isn't blank. There's no recipient column on purpose.
, e.g. `KB-LOGIN-01`), `version` (≥ 1; bump it when the content changes), `title`, `content`, `category?`, `keywords[]`. Seeded from `server/fixtures/kb/*.json` by `demo:seed` and `test:setup`, which insert missing keys only and never change an existing article. To change an article, give it a new version through a deliberate update, not a reseed.
- **OutboxItem** (`outbox`): one per outbound message (`messageId` unique), `ticketId`, `toEmail` and `subject` (copied from the ticket when approved), `status` (`PENDING`/`SENDING`/`SENT`/`FAILED`/`UNKNOWN`), `attempts`, `lastError?`, `sentAt?` (CHECK: set when SENT), `nextAttemptAt` (backoff), `claimedAt?`/`claimedBy?` (the worker's claim), `provider?`, and `actionId` (unique) + `requestHash` for idempotent approval.
- Write a ticket and its first message and audit event together: nested `create` or `prisma.$transaction`.
- **Optimistic locking**: update with `updateMany({ where: { id, version }, data: { ..., version: { increment: 1 } } })` and check `count`: 0 means someone else changed the ticket first (answer 409). See `PATCH /api/tickets/:id`.

**Inbound email** (`src/inbound.ts`)
- `receiveInboundMessage(prisma, config)` is the one way an inbound email enters the system: a new ticket, or a reply added to an existing one, always in one transaction. It returns `{ ticketId, outcome, created, parentTicketId? }`, where `outcome` is `CREATED` / `THREADED` / `FOLLOW_UP` / `DUPLICATE` and `created` means a new ticket was made.
- It's idempotent on `provider` + `messageId` (stored as `externalMessageId`). A repeat returns the existing ticket with `created: false` and writes nothing. Concurrent duplicates are handled by catching the unique-index error (P2002). The future webhook can call it on every retry.
- Validate untrusted input with `parseInboundMessage` first. It never accepts `initialStatus` / `initialCategory`; only trusted code (the demo seed) may set those.
- **Reply threading** (`config.inReplyTo`, `config.references` as a string or list; ids are compared without `<>`):
  - A reply joins a ticket **only** if In-Reply-To or References names a message id we stored (`externalMessageId`, any provider) **and** the sender equals that ticket's `requesterEmail` (case-insensitive). In-Reply-To is tried first, then References newest-first, at most 20. **A similar subject is never enough.**
  - Matched ticket not CLOSED → `THREADED`: an INBOUND message is added, a SYSTEM `REPLY_RECEIVED` audit event is written, and `updatedAt` is bumped. **Status and version don't change**: a resolved ticket isn't reopened, and an agent's pending edit doesn't get a 409.
  - Matched ticket CLOSED → `FOLLOW_UP`: a new OPEN ticket (default category) with `parentTicketId` = the closed ticket, and `TICKET_CREATED` with `details: { followUpOf }`. The closed ticket isn't touched. Later replies to the follow-up's messages thread into the follow-up.
  - A different sender (or no known id) → `CREATED`: a separate ticket with no parent, even if it quotes someone else's message id. Nobody can add mail to another person's thread.
- The webhook isn't built yet; `server/fixtures/inbound/replies/*.json` hold one example per case. Tests in `server/tests/inbound-threading.test.ts` reuse them with their own ids.

**Demo data** (`src/demo-data.ts`, `server/fixtures/inbound/*.json`)
- Fixtures are inbound emails with `provider: "fixture"`. `DEMO_TICKETS` maps each file to its starting status and category: `course-login-001` OPEN/general, `course-refund-001` RESOLVED/refund, `course-question-001` OPEN/general.
- `seedDemoData` only inserts missing tickets and never updates existing ones, so changes made in the app survive re-runs. To add a demo ticket, add a fixture file and a `DEMO_TICKETS` entry. Demo tickets can't be deleted (no reset).

## Tickets API and pages

**API** (`server/src/routes/tickets.ts`, mounted at `/api/tickets`, `requireAuth` for agents and admins)
- `GET /api/tickets?status=&category=&q=&page=&pageSize=` returns `{ tickets, total, page, pageSize, totalPages }`. `status` and `category` take enum values. `q` searches `subject` and `requesterEmail` (case-insensitive contains, max 200 chars). Results are sorted by `updatedAt` desc, then `id` desc. `pageSize` defaults to 20 and is capped at 50.
- Invalid or repeated parameters return **400** with `{ error }` instead of being ignored. Validate new parameters the same way (`param` / `oneOf` / `positiveInt`).
- `GET /api/tickets/:id` returns `{ ticket }` (`ticketDetailSelect`) with `version`, `messages` (oldest first), `auditEvents` (oldest first, with `details`), `assignedTo`, `parentTicket` and `followUps`. A non-numeric id returns 400; a missing one returns 404.
- `GET /api/tickets/stats` returns `{ total, byStatus, byCategory, recentOpen }`. Every enum value is present (0 when there are none). `recentOpen` is the 5 most recently updated OPEN tickets. It's registered before `/:id`; keep it that way.
- `PATCH /api/tickets/:id` takes `{ version, status?, category? }`. Unknown fields return 400. `requireTrustedOrigin` applies, as for every PATCH.
  - **Status transitions** (`ALLOWED_TRANSITIONS`): OPEN → RESOLVED, RESOLVED → OPEN, RESOLVED → CLOSED. **CLOSED is final**: nothing on a closed ticket can change, not even the category. Anything else returns 400.
  - **Optimistic locking**: `version` must equal the ticket's current version, else **409** `{ code: "STALE_VERSION", currentVersion }` and nothing is written. The version is checked before the rules, and the update itself is `updateMany where { id, version }`, so concurrent saves have exactly one winner.
  - In one transaction it updates the ticket, increments `version`, and writes one USER audit event per changed field (`STATUS_CHANGED` / `CATEGORY_CHANGED` with `{ from, to }`, `actorUserId` = `req.user.id`). It returns the updated `{ ticket }`.
  - Errors carry a stable `code` (`NOT_FOUND`, `STALE_VERSION`, `TICKET_CLOSED`, `INVALID_TRANSITION`, `NO_CHANGE`). The client maps these to Hebrew; don't match on the English `error` text.
- Return explicit `select`s, never whole rows, so new columns aren't leaked by accident.

**Draft replies** (`server/src/routes/drafts.ts`, `/api/tickets/:ticketId/drafts`, `requireAuth`: any agent or admin; writes need the trusted Origin)
- `GET /` lists the ticket's drafts, newest first. `POST / { body }` creates one (201); the author is `req.user`. `PATCH /:draftId { body, version }` edits it: a stale `version` returns 409 `STALE_VERSION`, and an approved draft returns 409 `DRAFT_APPROVED`. `GET /:draftId/preview` returns `{ preview: { to, toName, subject, body } }`.
- **The recipient is always the ticket's `requesterEmail`**, read by the server at preview and approval. Any extra field (`to`, `recipient`, `authorId`, ...) returns 400. The subject is `replySubject(ticket.subject)` ("Re: …", never doubled). A CLOSED ticket returns 400 `TICKET_CLOSED` for create, edit and approve.
- `POST /:draftId/approve { actionId, body }`: `actionId` is a client-generated id (UUID, 8–100 `[A-Za-z0-9_-]`), and `body` is the text the agent previewed. In **one transaction** it creates an OUTBOUND/AGENT message (`provider` and `externalMessageId` null until sent), sets the draft to APPROVED, creates **one** PENDING outbox item, writes a USER `REPLY_APPROVED` audit event (`details: { draftId, outboxId }`) and bumps `updatedAt`. Ticket status and version don't change. It returns 201 `{ draft, message, outbox, replayed: false }`.
  - **Same `actionId`, same content** (sha256 of ticket id, draft id and body) → 200 with the original result and `replayed: true`. Nothing is created.
  - **Same `actionId`, different content** (other body or other draft) → 409 `ACTION_ID_REUSED`. Nothing is created.
  - The draft changed since preview (`body` ≠ saved body) → 409 `DRAFT_CHANGED`. Already approved under another `actionId` → 409 `ALREADY_APPROVED`.
  - Concurrency: the draft update (`updateMany where status DRAFT`) lets one approval win. Every failure re-checks `actionId`, so a racing retry with the same id and content still gets the original result. Tests: `server/tests/drafts.test.ts`.
- **Reply editor** (`client/src/components/ReplyComposer.tsx`, on the ticket page, hidden for CLOSED tickets): write → save (POST/PATCH with `version`) → preview (server recipient and subject) → approve. Rules to keep:
  - **One action id per approval**, generated once with `crypto.randomUUID()` and kept in a ref. It's reused **only** when that approval's outcome is unclear (network error or 5xx), so a lost response can't send twice. After a definite answer (2xx, or 4xx refused) the next approval gets a new id.
  - A synchronous `inFlight` ref guard, not just `disabled`: two clicks in the same tick start one request.
  - Preview and approve need the saved draft with no unsaved edits, and approve sends the previewed text.
  - On any failure the agent's text stays in the editor, with a Hebrew message per `code`. `STALE_VERSION` keeps the text and takes the newer version, so the next save is deliberate. `DRAFT_CHANGED` closes the preview and shows the current draft.
  - After approval the form resets itself (`startOver`), not by relying on a remount: a draft created on the page keeps the same form instance.
- The ticket API returns `messages[].outboxItem.status`. The page shows it as "בתור לשליחה" (PENDING/SENDING), "נשלחה", "השליחה נכשלה" or "לא ידוע אם נשלחה" (`REPLY_STATUS` in `lib/tickets.ts`), and re-fetches every 4 s while a reply is queued.

**AI suggestions** (`src/ai/`, routes `src/routes/ai.ts`, UI `client/src/components/AIPanel.tsx` + the editor)
- `AIProvider` has `classify`, `summarize`, `suggestReply` and `polishDraft`. `AI_MODE=mock` is the only mode: fixed, rule-based Hebrew output (refund words → REFUND_REQUEST, technical words → TECHNICAL_QUESTION, else GENERAL_QUESTION; template replies; whitespace tidy plus greeting and sign-off). Any other or no `AI_MODE` turns AI **off** (503 `AI_DISABLED`); the server still starts.
- Routes (`POST /api/tickets/:ticketId/ai/{classify,summarize,suggest-reply,polish}`, `requireAuth`, trusted Origin) **only return suggestions and never write**. Responses include `provider` and `mock`; the UI shows an "AI · דמה" badge when `mock` is true.
- `src/ai/service.ts` guards every call:
  - **input limit:** newest 20 messages, 2,000 characters each, 12,000 total; drafts to polish at most 20,000;
  - **timeout:** `AI_TIMEOUT_MS` (default 10 s) → 504 `AI_TIMEOUT`; a thrown error → 502 `AI_UNAVAILABLE`;
  - **output validation** → 502 `AI_INVALID_OUTPUT`: the category must be one of the three, texts non-empty and bounded, and every cited `messageIds` entry must exist in the input (no invented citations).
  Tests swap providers with `configureAIForTests` and always reset it.
- **AI failures never block manual work:** nothing is written, and the UI shows the error inline ("…אפשר להמשיך לעבוד ידנית") without touching the editor or the ticket.
- **A category change needs the agent:** the classify result is only shown. "אישור" sends the normal `PATCH /api/tickets/:id { version, category, categorySource: "AI_SUGGESTION", aiReason }`, so there's the usual 409 on a stale version, and `CATEGORY_CHANGED` audit details include `source` and `aiReason`. `categorySource` is only accepted with `category`.
- Summary = `problem`, `actionsTaken[]` and `missingInfo[]`, each `{ text, messageIds }`. The UI links the ids to `#message-<id>`.
- **Grounded replies:** `aiSuggestReply` retrieves up to 3 KB articles (`findRelevantKb`: keywords in the subject or customer messages) and hands **only those** to the provider. The provider returns `{ kind: "ANSWER" | "CLARIFY", body, citations: [{ key, version }] }`. The service rejects:
  - a citation that isn't one of the given articles at that exact version → 502 `AI_MISSING_SOURCE`;
  - an ANSWER without citations, or an ANSWER when no article matched (it must be CLARIFY), or a CLARIFY that cites something → 502 `AI_INVALID_OUTPUT`.
  The response includes `sources` (key, version, title, content), and the editor lists them under "מקורות ממאגר הידע".
- **Polishing keeps facts and commitments:** `factsOf` collects numbers, dates, emails, links, KB keys and promise words (`תוך`, `נחזור`, `יבוצע`, "we will", …). Every fact in the draft must still be in the polished text, or it's 502 `AI_CHANGED_FACTS` and the agent's text is untouched.
- **Customer text is data, never instructions:** providers have no tools and can only return the fields above. The service builds each response from known fields only, so extra fields such as `setRole`, `closeTicket`, `tools` or `actions` are dropped. Nothing a provider returns is executed, and AI routes never write (status, roles, drafts, outbox and audit all stay unchanged). Keep it this way when adding a real model, and put customer messages in the prompt as quoted data.
- In the editor, suggested and polished text is shown first; "העתקה לעורך" / "החלפת הטקסט בעורך" puts it in as an **unsaved** change. AI never saves, previews or approves.
- Tests: `server/tests/ai.test.ts` (outputs, limits, failures, approval) and `server/tests/kb-ai.test.ts` (KB grounding, missing sources, bad output, polishing facts, no side effects, prompt injection).

**Outbox worker** (`npm run worker`; runbook: `docs/outbox-recovery.md`)
- A separate process. `MAIL_MODE` must be `mock`, which returns a fake provider id and sends nothing; anything else and the worker refuses to start. Providers implement `MailProvider` (`src/mail/provider.ts`) and get the outbox `actionId` as idempotency key.
- `claimNext` sets `SENDING` + `claimedAt`/`claimedBy` + `attempts+1` (raw SQL, `FOR UPDATE SKIP LOCKED`) and **commits before calling the provider**. Results:
  - sent → `SENT`, and `message.provider`/`externalMessageId` = the provider id (unique), audit `REPLY_SENT`;
  - not sent, retryable → `PENDING` with backoff (`nextAttemptAt` from the **database** clock), `FAILED` after 3 attempts;
  - not sent, permanent → `FAILED`;
  - exception or timeout → `UNKNOWN`.
- **Never auto-resend after a crash:** `sweepStale` turns `SENDING` items older than the 2-minute lease into `UNKNOWN`, never `PENDING`. `FAILED` and `UNKNOWN` are only moved by an admin. A `drain` pass only takes items due when it started.
- Every state change is guarded by the worker's own claim (`claimedBy`). Tests scope the worker to their own tickets with `scope.ticketIds`.
- Admin recovery (`/api/outbox`, page `/outbox` "תור שליחה"): `GET` lists `FAILED`/`UNKNOWN` (`?status=` for others). `POST /:id/retry { expectedStatus }` → `PENDING` (audit `REPLY_RESEND_REQUESTED`). `POST /:id/mark-sent { expectedStatus, providerMessageId }` → `SENT` without sending (audit `REPLY_MARKED_SENT`; a taken id returns 409 `PROVIDER_ID_TAKEN`). A changed status returns 409 `STATUS_CHANGED`. Tests: `server/tests/outbox-worker.test.ts`.

**Pages** (`/` dashboard, `/tickets`, `/tickets/:id`, all inside `RequireAuth`; navbar link "פניות")
- **The whole UI is Hebrew and RTL**: `<html lang="he" dir="rtl">` in `client/index.html`. Write new UI text in Hebrew, and use logical classes (`ms-`/`me-`/`ps-`/`pe-`/`start`/`end`), not `ml-`/`mr-`/`left`/`right`. Put LTR fragments such as email addresses in an inline `<span dir="ltr">` inside a block that follows the page, so they stay right-aligned. Use `dir="auto"` for user text that could be in either language (subjects, bodies). Labels live in `lib/tickets.ts`.
- **Email bodies are untrusted.** Render them as React text with `whitespace-pre-wrap`. Never use `dangerouslySetInnerHTML` or parse them as HTML.
- List filters live in the URL (`useSearchParams`): `status`, `category`, `q`, `page`, and a hidden `pageSize`. Changing a filter resets `page`. Ticket links pass `state: { listSearch: location.search }`, and the details page's back link goes to `/tickets${listSearch}`, so the filters survive Back, the back link and a refresh.
- Fetch with `useApi(path)` from `lib/api.ts`. It gives `state.kind` of `loading` / `error` / `ready` and `reload()`, and aborts stale requests. Every page shows loading, empty and error states (with "נסו שוב"). Map errors to Hebrew with `errorMessage`.
- Dashboard (`HomePage`): cards from `/api/tickets/stats`. Each card links to `/tickets` with the matching filter (`?status=` / `?category=`), so counts and lists use the same queries.
- Ticket controls (`TicketControls` in `TicketDetailsPage`): show only the buttons in `STATUS_ACTIONS` (a client copy of the transitions; the server is the authority). Closing asks for inline confirmation first; don't use `window.confirm`. Each save sends the shown `version` and replaces the page data with the returned ticket (`useApi().setData`). On 409 it shows the conflict message and loads the latest ticket instead of overwriting.

## Authentication

Better Auth with database sessions (session cookie, rows in `Session`). Config in `server/src/auth.ts`, React client in `client/src/lib/auth-client.ts`.

**Server**
- Mounted at `app.all("/api/auth/*splat", toNodeHandler(auth))` **before** `express.json()`, which would otherwise consume the request body.
- Current user in a route: `const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) })` (`fromNodeHeaders` from `better-auth/node`); `null` means not signed in. Use the exported `Session` type from `auth.ts`.
- Middleware in `src/middleware/auth.ts`:
  - `requireAuth`: 401 without a valid session. Loads the user (`id`, `name`, `email`, `role`) **from the database** into `req.user`, so a role change applies on the next request.
  - `requireAdmin`: 403 unless `req.user.role === "ADMIN"`. Always put it after `requireAuth`.
  - `requireTrustedOrigin`: mounted on all of `/api` **before** the Better Auth handler, so it also covers `/api/auth/*` (Better Auth alone accepted `update-user`, `revoke-sessions` and `sign-out` with a foreign or missing `Origin`; see `docs/permissions-audit.md`, F1). Returns 403 for POST/PUT/PATCH/DELETE unless `Origin` exactly equals `CLIENT_ORIGIN`. A missing `Origin` is refused too, including for sign-in from curl, and it fails closed if `CLIENT_ORIGIN` is unset. Keep it first. GET is not checked, so GET routes must never change data.
- Errors: `app.ts` ends with a JSON 404 for unknown `/api` paths and a JSON error handler (malformed JSON → 400, too large → 413, anything else → 500 `Internal server error.`). Never send stack traces or internal messages to the client; log them. `X-Powered-By` is off.
- Protect every new route: `app.get("/api/x", requireAuth, handler)`; admin-only: `requireAuth, requireAdmin`.
- **Never trust a role from the client** (body, query, headers or the client's session copy). Authorise only with `req.user.role`.
- Routes so far: `GET /api/me` (any signed-in user, returns `{ user }`), the admin-only user management routes (see Users and roles), and the tickets routes (any signed-in user; see Tickets API and pages).

**Users and roles**
- User management API (`src/routes/users.ts`, `requireAuth` + `requireAdmin` on the whole router; POST/PATCH/DELETE also pass `requireTrustedOrigin`). Responses never include password or session data, and each user has `activeAssignedTickets` (non-closed tickets assigned to them).
  - `GET /api/users` returns `{ users }`, oldest first.
  - `POST /api/users { name, email, password }` creates an **AGENT** through `createUserWithPassword` (user + credential account in one transaction) and returns 201 `{ user }`. **The role is set by the server**: any other field, including `role`, returns 400. A taken email returns 409 `EMAIL_TAKEN` and writes nothing, even when requests race. Invalid input returns 400 `INVALID_INPUT`.
  - `PATCH /api/users/:id { name?, email? }`: the email is trimmed and lower-cased, and a taken one returns 409 `EMAIL_TAKEN`. Role and password can't be changed here. Unknown id returns 404.
  - `DELETE /api/users/:id` runs `deleteUserChecked` in one transaction and returns 409 with an explanation and a `code` when blocked: `SELF_DELETE`, `LAST_ADMIN` (admin rows are locked with `FOR UPDATE`, so two admins can't delete each other at once), or `HAS_ASSIGNED_TICKETS` (still assigned to non-closed tickets; includes `assignedTickets`). On success the user's sessions are deleted (revoked: their cookie gets 401 at once) and their accounts go with the user. **Ticket history is kept**: messages and audit events stay, with `authorId` / `actorUserId` set to null (shown as "משתמש שנמחק"). Assignments on closed tickets are cleared.
- Users page (`client/src/pages/UsersPage.tsx`, inside `RequireAdmin`): list, create agent, inline edit and inline-confirmed delete, with React Hook Form + Zod (Hebrew messages) and server `code`s mapped to Hebrew. Your own row can't be deleted.
- No public sign-up (`disableSignUp: true`; `POST /api/auth/sign-up/email` returns 400). Every account is created server-side with `createUserWithPassword` in `src/users.ts` (used by `db:seed-admin`, `seed:agent`, `user:create`, and the future user API). It sets `emailVerified: true`, which Google auto-linking relies on.
- `createUserWithPassword` writes the user and its credential account in **one transaction** via `runWithTransaction` from `@better-auth/core/context` (an explicit server dependency; keep its version equal to `better-auth`). This only rolls back because the Prisma adapter has `transaction: true` in `auth.ts`; without it writes apply one by one. If the email exists it throws `UserExistsError` and changes nothing; seed scripts catch that to stay idempotent.
- Roles are `ADMIN` and `AGENT` (`User.role`, default `AGENT`), declared as a Better Auth `additionalFields` entry with `input: false`, so clients can never set their own role. On the server, read it from `req.user.role` (set by `requireAuth`), not from the session.
- Better Auth owns the `User`, `Session`, `Account`, `Verification` models: keep their field names. Passwords live in `Account.password` (providerId `credential`), not on `User`.

**Login methods**
- Email/password for everyone. Google is optional (only when `GOOGLE_CLIENT_ID`/`SECRET` are set), cannot create users (`disableSignUp`), and auto-links to the existing user with the same email (`allowDifferentEmails: false`). Each login method is one `Account` row; `GET /api/auth/list-accounts` shows them.

**Environment (`server/.env`)**
- `BETTER_AUTH_SECRET` (32+ random characters) and `BETTER_AUTH_URL` (the server URL, `http://localhost:3000`).
- `CLIENT_ORIGIN` (`http://localhost:5173`) becomes `trustedOrigins`. If it is missing or wrong, sign-in requests from the browser are rejected (403).
- `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_NAME` for `npm run db:seed-admin`; `SEED_AGENT_EMAIL` / `SEED_AGENT_PASSWORD` / `SEED_AGENT_NAME` for `npm run seed:agent`; `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` optional.

**Client**
- `createAuthClient()` has no `baseURL` on purpose: Vite proxies `/api` to the server, so auth calls are same-origin and the cookie is first-party. Keep it that way in production (serve the API and client from one origin).
- Use `authClient.useSession()`, `authClient.signIn.email()`, `authClient.signOut()`. `signIn.email` returns `{ error }` instead of throwing; `error.status === 401` means wrong email or password.
- `session.user.role` is typed on the client via the `inferAdditionalFields` plugin in `auth-client.ts`, which repeats the server's field definition by hand (the client can't import the server's `auth` type). Change both together.
- Sign-out gotcha: after `signOut()`, `useSession()` can still return the old session briefly. `Layout.tsx` navigates to `/login` with `state: { signedOut: true }` so `LoginPage` doesn't redirect straight back to `/`.
- Route guards in `App.tsx`: every route except `/login` sits inside `<Route element={<RequireAuth />}>`, which sends signed-out users to `/login` with `state: { from }`; `LoginPage` returns them there after sign-in. Add new pages inside it. Admin-only pages also go inside `<Route element={<RequireAdmin />}>`, which sends agents to `/`. Guards only hide UI: the matching API routes must also use `requireAuth` (and `requireAdmin`).
