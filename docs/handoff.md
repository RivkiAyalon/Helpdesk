# Handoff

A short guide for whoever picks this project up next. The full details are in [CLAUDE.md](../CLAUDE.md), the [README](../README.md) and the other files in `docs/`.

## What it is

A Hebrew (RTL) support helpdesk for a course:
- Customer emails become tickets.
- Agents and admins handle them; AI (mock) suggests a category, a summary and a reply grounded in a small knowledge base.
- An agent approves every reply, and a separate worker sends it (mock).

Everything runs locally: React 19 + Vite client, Express 5 + Prisma 7 server, PostgreSQL 17 in Docker, Better Auth database sessions, and Node.js 24 (not Bun).

## Start it (about 5 minutes)

```bash
npm install
cp server/.env.example server/.env        # local demo values; change them for anything but local use
npm run db:up && npm run db:migrate        # fresh database only; on existing data see CLAUDE.md "Migrations"
npm run db:seed-admin && npm run seed:agent && npm run demo:seed
npm run dev                                # http://localhost:5173  (API on 3000)
npm run worker                             # second terminal: sends approved replies (mock)
```

Tests (they never touch the dev database):

```bash
cp server/.env.test.example server/.env.test && npm run test:setup   # once
npm test            # 144 integration tests on helpdesk_test
npm run test:e2e    # Playwright full flow on test ports 3100 / 5273 / 3200
```

## Where things are

| Need | Look at |
| --- | --- |
| Routes, request and response shapes, error codes | [api.md](api.md) |
| Who can do what, and the security findings | [permissions-audit.md](permissions-audit.md) |
| Stuck or failed sends | [outbox-recovery.md](outbox-recovery.md) |
| Logs vs ticket history | [logging.md](logging.md) |
| Browser test | [e2e.md](e2e.md) |
| What was accepted, with evidence | [acceptance.md](acceptance.md) |
| Schema and the database rules (CHECKs, no-delete trigger) | `server/prisma/schema.prisma`, `server/prisma/migrations/` |

## Rules that must not be broken

1. **Never reset, clean or "restore" the dev database with SQL**, and never delete audit events. Undo test changes through the app's API, or test inside a rolled-back transaction. Tests use `helpdesk_test` only.
2. **Migrations without resets.** `prisma migrate dev` can't run non-interactively; use `migrate diff` → review → `migrate deploy` → `db:generate`.
3. **Tickets are never deleted** (a database trigger enforces this). Closed is final; replies to closed tickets become follow-ups.
4. **Authorization only from the server:** `requireAuth` / `requireAdmin`, with the role read from the database. Never use a role from the client. `requireTrustedOrigin` stays first, before Better Auth. Public sign-up stays off.
5. **AI never writes and never sends.** Customer text is data. Category changes and replies need an agent.
6. **The worker never resends an unclear send automatically.** UNKNOWN and FAILED items are moved only by an admin.
7. **No secrets in git, logs, screenshots or reports.** Only `*.example` env files are committed.
8. **Don't move or force-push the `assignment-1` tag**, and don't merge into `main` without the owner.

## Open items

- **Optional extensions, not done:**
  - a real mail provider and inbound webhook;
  - a real AI model (Claude API);
  - Dockerfiles and deployment (see README "Deployment with HTTPS").
- **Missing features:** assigning tickets to agents, changing roles or resetting passwords from the UI.
- **Flaky test:** `outbox-worker.test.ts` "lists FAILED and UNKNOWN items for admins only" sometimes times out in full runs. The cause isn't found yet; see [acceptance.md](acceptance.md) "Open issues".
- **Data Grid evidence:** the four screenshots are collected by hand; not part of the repository yet.
- **`npm audit`:** reports warnings in Prisma's command-line tool dependencies (not the running app).

## People and accounts

Local demo accounts come from your own `server/.env` and `server/.env.test`. No real credentials are in the repository.
