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
│   ├── src/components/      Layout.tsx: nav bar (Users link for admins, user name, Sign out) and <Outlet />; RequireAdmin.tsx route guard
│   ├── src/lib/auth-client.ts Better Auth React client (authClient.useSession, signIn, signOut)
│   ├── src/pages/           One component per page
│   └── vite.config.ts       Tailwind plugin; proxies /api → http://localhost:3000
├── server/                  Express 5 + TypeScript (ESM, run with tsx)
│   ├── src/index.ts         App entry and routes (/api/health, /api/me, /api/users)
│   ├── src/middleware/auth.ts requireAuth, requireAdmin, requireTrustedOrigin
│   ├── src/db.ts            Shared PrismaClient (PrismaPg driver adapter)
│   ├── src/auth.ts          Better Auth config (email/password, optional Google, roles, DB sessions)
│   ├── src/users.ts         createUserWithPassword: the only way accounts are created
│   ├── src/scripts/         One-off scripts (prisma-test.ts, seed-admin.ts, seed-agent.ts, create-user.ts)
│   ├── src/generated/prisma Generated Prisma client (gitignored, do not edit)
│   ├── prisma/schema.prisma Database schema
│   ├── prisma/migrations/   SQL migrations (committed)
│   ├── prisma.config.ts     Prisma 7 config: schema path, DATABASE_URL
│   └── .env                 Local secrets (gitignored); copy from .env.example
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
| `npm run db:test` | Prisma smoke test: write, read back and delete a sample ticket |
| `npm run db:seed-admin` | Create the first admin from `ADMIN_*` vars in `server/.env` (idempotent) |
| `npm run seed:agent` | Create the demo agent from `SEED_AGENT_*` vars in `server/.env` (idempotent: never changes an existing user's password or role) |
| `npm run user:create -- --email <e> --password <p> --name "<n>" [--role AGENT|ADMIN]` | Create a login account (stopgap until the Phase 3 user API) |
| `npm run typecheck -w server` | Type-check the server |

## Conventions and gotchas

- Prisma 7: `prisma migrate dev` does **not** regenerate the client. Run `npm run db:generate` after schema changes.
- Server is ESM with `module: NodeNext`: relative imports need the `.js` extension (`./db.js`).
- Import the Prisma client from `./generated/prisma/client.js`, via the shared `prisma` export in `src/db.ts`.
- Enum values in the schema are UPPER_SNAKE (`OPEN`, `REFUND_REQUEST`, `ADMIN`).
- React Router is v8 in declarative mode: import from `react-router` (not `react-router-dom`).
- Tailwind CSS v4: no `tailwind.config.js`; configured via `@tailwindcss/vite` and `@import "tailwindcss"` in `src/index.css`.
- Forms use React Hook Form with Zod: define a `z.object` schema, `useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) })`, `noValidate` on the `<form>`, and server errors via `setError('root.server', …)`. See `LoginPage.tsx`.
- Never commit `.env` files. Add new variables to `server/.env.example`.

## Authentication

Better Auth with database sessions (session cookie, rows in `Session`). Config in `server/src/auth.ts`, React client in `client/src/lib/auth-client.ts`.

**Server**
- Mounted at `app.all("/api/auth/*splat", toNodeHandler(auth))` **before** `express.json()`, which would otherwise consume the request body.
- Current user in a route: `const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) })` (`fromNodeHeaders` from `better-auth/node`); `null` means not signed in. Use the exported `Session` type from `auth.ts`.
- Middleware in `src/middleware/auth.ts`:
  - `requireAuth`: 401 without a valid session. Loads the user (`id`, `name`, `email`, `role`) **from the database** into `req.user`, so a role change applies on the next request.
  - `requireAdmin`: 403 unless `req.user.role === "ADMIN"`. Always put it after `requireAuth`.
  - `requireTrustedOrigin`: mounted on all of `/api` after the Better Auth handler. Returns 403 for POST/PUT/PATCH/DELETE unless `Origin` exactly equals `CLIENT_ORIGIN` (it fails closed if that is unset). GET is not checked, so GET routes must never change data. Better Auth checks `/api/auth` itself via `trustedOrigins`.
- Protect every new route: `app.get("/api/x", requireAuth, handler)`; admin-only: `requireAuth, requireAdmin`.
- **Never trust a role from the client** (body, query, headers or the client's session copy). Authorise only with `req.user.role`.
- Routes so far: `GET /api/me` (any signed-in user, returns `{ user }`) and `GET /api/users` (admin only, returns `{ users }` with `id`, `name`, `email`, `role`, `createdAt`; never password fields).

**Users and roles**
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
- Admin-only pages: nest the route under `<Route element={<RequireAdmin />}>` in `App.tsx` (`components/RequireAdmin.tsx`). Signed-out users go to `/login` with `state: { from }`, and `LoginPage` returns them there after sign-in; agents go to `/`. This only hides UI: the matching API routes must also use `requireAuth, requireAdmin`.
- Not built yet: there's no guard for "any signed-in user", so `/` and other non-admin pages don't redirect signed-out users.
