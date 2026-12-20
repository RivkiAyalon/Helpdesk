# Tech Stack

The stack as built for Assignment 2. Versions are the ones installed and tested on 2026-12-20 (exact versions in `package-lock.json`).

## Runtime: Node.js, not Bun

- **Node.js 24** (tested with v24.19.0) and **npm 11** (11.17.0), with npm workspaces (`client`, `server`).
- Assignment 1 used Node.js, and the course allows staying on it, so the course slides' Bun commands are replaced with their npm equivalents (`bun install` → `npm install`, `bun run x` → `npm run x`, `bunx` → `npx`). Bun is not used anywhere.
- TypeScript runs on the server through **tsx** 4.23 (dev, scripts and worker), and the build uses `tsc` (TypeScript 7.0).

## Frontend (`client/`)

- React 19.3 with TypeScript, built with Vite 8.3
- Tailwind CSS 4.3 (`@tailwindcss/vite`, no config file) and shadcn/ui components
- React Router 8.5 (declarative mode, imported from `react-router`)
- React Hook Form 7.94 with Zod 4.6 for forms and validation
- Better Auth React client (same-origin through the Vite `/api` proxy)
- The whole UI is Hebrew and right-to-left

## Backend (`server/`)

- Express 5.3 with TypeScript (ESM)
- Better Auth 1.7.29: email and password (Google optional), **database sessions** in an HttpOnly cookie, `cookieCache` off, public sign-up disabled, roles `ADMIN` / `AGENT`
- Structured JSON logs (`server/src/log.ts`), kept separate from the `audit_events` business history
- Outbox worker: a separate Node process (`npm run worker`)

## Database

- PostgreSQL 17 in Docker (`compose.yaml`, volume `pgdata`)
- `helpdesk` for development, `helpdesk_test` for tests (same server, separate database)

## ORM

- Prisma 7.10 with the PrismaPg driver adapter
- Migrations committed in `server/prisma/migrations`. CHECK constraints and the no-delete trigger on tickets live in migration SQL.

## AI

- An `AIProvider` interface with a **mock** provider (`AI_MODE=mock`): fixed, rule-based Hebrew output, marked "AI · דמה" in the UI
- A small knowledge base (`server/fixtures/kb`: KB-LOGIN-01, KB-REFUND-01, KB-RECORDINGS-01) with keys and versions
- A real model (Claude API) is an optional extension and **not connected**. Any `AI_MODE` other than `mock` turns AI off.

## Email

- Inbound: `receiveInboundMessage`, fed by JSON fixtures (`npm run demo:inbox`). No webhook yet.
- Outbound: Draft → approval → Outbox → worker with `MAIL_MODE=mock`, which returns a fake provider id and sends nothing.
- A real provider (SendGrid / Mailgun) is an optional extension and **not connected**.

## Testing

- Vitest 5.1 + Supertest 7.3: integration tests on `helpdesk_test`
- Playwright 1.66 with the installed Google Chrome: a browser test of the full flow on isolated test services

## Deployment

- Local only. Nothing is deployed. What an HTTPS deployment would need is described in the README under "Deployment with HTTPS".
