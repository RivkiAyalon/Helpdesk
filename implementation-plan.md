# Implementation Plan

## Phase 1: Project Setup

- [x] Initialize monorepo structure (`/client`, `/server`)
- [x] Set up Express server with TypeScript
- [x] Set up React app with TypeScript
- [x] Set up PostgreSQL database
- [x] Configure Tailwind CSS and React Router; welcome screen shows `GET /api/health`
- [x] Rename Docker Compose file to `compose.yaml`; verify PostgreSQL data persists across restarts
- [x] Create Prisma schema and initial migration; add Prisma test script (`npm run db:test`)
- [x] Write CLAUDE.md and README.md
- [x] Initialize Git repository with `.gitignore`

## Phase 2: Authentication

- [x] Create login page
- [x] Implement login API endpoint
- [x] Implement session-based authentication middleware
- [x] Implement logout API endpoint
- [x] Add route protection on the frontend (redirect to login if unauthenticated)

## Phase 3: User Management

- [x] Create user management page (admin only)
- [x] Implement create agent API endpoint
- [x] Implement list users API endpoint
- [x] Implement edit user API endpoint
- [x] Implement delete user API endpoint
- [x] Add role-based access control (admin vs agent)

## Phase 4: Ticket CRUD

- [x] Extend the schema: ticket version and parent ticket, message direction and provider ids, audit events; tickets can't be deleted
- [ ] Implement create ticket API endpoint: not planned; tickets are created only from inbound email (`receiveInboundMessage`), as the scope describes
- [x] Implement list tickets API endpoint (with filtering by status and category, sorting)
- [x] Implement get ticket API endpoint
- [x] Change ticket status and category (`PATCH /api/tickets/:id`: allowed transitions, optimistic locking, audit events) with controls on the ticket page
- [ ] Implement update ticket API endpoint (change status, assign agent): assigning is still missing
- [x] Create ticket list page with filtering and sorting (sorted by last update; search and pagination too)
- [x] Create ticket detail page

## Phase 5: AI Features

- [x] AI provider interface with `AI_MODE=mock` (fixed outputs, input limits, timeout, output validation)
- [ ] Set up Claude API integration
- [x] Implement auto-classification endpoint (categorize incoming tickets): a suggestion the agent approves; not automatic yet
- [x] Implement AI summary endpoint (generate ticket summary): problem, actions taken, missing info, with message citations
- [x] Implement AI suggested reply endpoint (plus polishing the agent's draft)
- [x] Build knowledge base structure and seed with initial content (KB-LOGIN-01, KB-REFUND-01, KB-RECORDINGS-01; keys and versions; replies cite only given articles)
- [x] Integrate AI features into ticket detail page UI

## Phase 6: Email Integration

- [ ] Set up email provider (SendGrid/Mailgun)
- [x] Create tickets from inbound emails in one transaction, ignoring repeated messages (`receiveInboundMessage`, tested with fixture emails via `demo:inbox` and `demo:seed`)
- [ ] Implement inbound email webhook to create tickets
- [x] Draft replies and outbox: agents save, edit and preview drafts; approval creates the outbound message and one outbox item idempotently (API, tests, and a Hebrew reply editor on the ticket page with reply status)
- [x] Outbox worker (`npm run worker`, `MAIL_MODE=mock`): sends approved replies through the mock provider, records the provider id, handles failed and unknown results without auto-resending after a crash; admin recovery page (`/outbox`)
- [ ] Implement outbound email sending when an agent replies (a real mail provider instead of the mock)
- [x] Handle email threading (replies linked to existing tickets): in `receiveInboundMessage`, by reply headers + same sender; replies to closed tickets become follow-ups. Tested with fixtures; the webhook still has to call it

## Phase 7: Dashboard

- [x] Create dashboard page with ticket overview stats (open, resolved, closed counts)
- [x] Add tickets by category breakdown
- [x] Add recent tickets list (recently updated open tickets)
- [x] Add quick filters to navigate to filtered ticket list (each dashboard card)

## Phase 8: Polish & Deployment

- [x] Add input validation and error handling across all endpoints (unknown fields and bad parameters → 400 with a stable `code`, JSON error handler without stack traces; covered by `authz`, `drafts`, `ai` and `acceptance` tests)
- [x] Add loading states and error states on the frontend (every page has loading, empty and error states with "נסו שוב"; checked in the browser, and the Playwright flow passes through them)
- [ ] Write Dockerfile for server and client
- [ ] Set up Docker Compose for local development: only PostgreSQL runs in Docker (`compose.yaml`); the server, client and worker run with npm
- [ ] Write deployment configuration

## Phase 9: Testing, observability and handoff (Assignment 2)

- [x] Separate test database `helpdesk_test` and test ports (3100 / 5273 / 3200); `test:setup` never resets
- [x] Vitest + Supertest integration tests (144 in 9 files), including negative authorization tests and the permissions audit (`docs/permissions-audit.md`)
- [x] Structured technical logs separate from audit events, with tests that logs contain no secrets (`docs/logging.md`)
- [x] Playwright browser test of the full flow on isolated test services (`npm run test:e2e`, `docs/e2e.md`)
- [x] API contract (`docs/api.md`), acceptance report (`docs/acceptance.md`), handoff (`docs/handoff.md`), backup and restore, and HTTPS deployment notes
- [x] Clean-copy check of the Assignment 2 version (2026-12-21): setup, app, worker and `npm test` from the README
- [x] Data Grid evidence (four items, collected by hand on 2026-12-21): Pass, see [docs/evidence/datagrid.md](docs/evidence/datagrid.md)
