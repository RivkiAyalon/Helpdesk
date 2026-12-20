# Auth and permissions audit

**Date:** 2026-12-20 · **Branch:** `feat/better-auth` · **Scope:** authentication, sessions, roles, CSRF/origin checks and error responses for `/api/auth/*`, `/api/me`, `/api/users` and `/api/tickets`.

**Method:**
1. Read the code paths that decide who can do what: `server/src/app.ts`, `auth.ts`, `middleware/auth.ts`, `routes/users.ts`, `routes/tickets.ts`, `users.ts`, and the client's `auth-client.ts` and route guards.
2. Wrote negative integration tests (`server/tests/authz.test.ts`, Vitest + Supertest) that run against the **test database `helpdesk_test`** only.
3. Ran a one-off probe before fixing anything, to record how the server behaved. Findings were fixed and then retested.

No dev data was used or changed. Test users are created and deleted through the admin API, and sessions are signed out.

## Summary

| ID | Finding | Severity | Status |
| --- | --- | --- | --- |
| F1 | Better Auth's cookie-authenticated write routes accepted a foreign or missing `Origin` | Medium | **Fixed** |
| F2 | Malformed JSON returned an HTML error page with a stack trace and server paths | Low | **Fixed** |
| F3 | Unknown `/api` paths returned an HTML 404 page | Info | **Fixed** |
| F4 | `X-Powered-By: Express` header on every response | Info | **Fixed** |
| F5 | Login rate limiting is off outside production, and in-memory only | Low | Open (for deployment) |
| F6 | Users can rename themselves through Better Auth's `update-user` | Info | Accepted |
| F7 | The session cookie is `Secure` only when the app runs on HTTPS | Info | Open (for deployment) |
| F8 | A deleted user's name isn't kept in ticket history | Info | Known limitation |
| F9 | An admin who edits a user's email also decides which Google account links to them | Info | Accepted |

## Findings

### F1: Better Auth write routes accepted a foreign or missing Origin (Medium, fixed)

**What:** Our `requireTrustedOrigin` check (403 unless `Origin` equals `CLIENT_ORIGIN`) was mounted after the Better Auth handler, so it never ran for `/api/auth/*`. Better Auth checks the origin on sign-in, but its other routes accepted requests that carried the session cookie with any `Origin`, or with none.

**Evidence** (probe against the test database, before the fix):

| Request (with a valid session cookie) | Result before the fix |
| --- | --- |
| `POST /api/auth/update-user` with `Origin: http://evil.example` | 200, and **the user's name changed** |
| `POST /api/auth/update-user` with no `Origin` | 200 |
| `POST /api/auth/revoke-sessions` with a foreign `Origin` | 200, and **the user was signed out everywhere** |
| `POST /api/auth/sign-out` with a foreign or missing `Origin` | 200, signed out |
| `POST /api/auth/sign-in/email` with no `Origin` and no cookie | 200 (Better Auth allows this for non-browser clients) |

**Impact:** A page on another origin could rename the signed-in user or end their sessions. The browser's `SameSite=Lax` cookie stops this from other *sites*, but not from the same site: other ports on `localhost`, or sibling subdomains in production. Roles could not be changed (`role` has `input: false`), and our own `/api/users` and `/api/tickets` routes were already protected.

**Fix:** `server/src/app.ts` now mounts `requireTrustedOrigin` on `/api` **before** the Better Auth handler. Every POST/PUT/PATCH/DELETE under `/api`, including all Better Auth routes, needs `Origin` to equal `CLIENT_ORIGIN`. A missing `Origin` is refused too, which now includes sign-in from tools such as curl. Browsers always send `Origin` on these requests, and sign-in and sign-out in Chrome still work.

**Retest:** for both a foreign and a missing `Origin`, the following all return 403, and the user's name, password and session are unchanged:
- `update-user`, `revoke-sessions`, `revoke-other-sessions`, `change-password` and `sign-out`;
- sign-in, which also creates no session.

### F2: Stack traces in error responses (Low, fixed)

**What:** A request with a malformed JSON body reached Express's default error handler. Outside production it answers with an HTML page that includes the stack trace and `node_modules` paths. The probe returned `400 text/html` with a stack trace. Production mode hides the stack, but the response was still HTML.

**Fix:** `app.ts` has a JSON error handler. Malformed JSON gets `400 {"error":"The request body is not valid JSON."}`, a body that's too large gets 413, and anything else gets `500 {"error":"Internal server error."}`. Details go to the server log only.

**Retest:** malformed JSON returns a JSON 400 with no stack trace, no `node_modules` path and no `SyntaxError` text.

### F3: HTML 404 for unknown API paths (Info, fixed)

**Fix and retest:** `app.ts` answers unknown `/api/*` paths with `404 {"error":"Not found."}`.

### F4: `X-Powered-By` header (Info, fixed)

**Fix and retest:** `app.disable("x-powered-by")`. The header is gone.

### F5: Login rate limiting (Low, open)

Better Auth limits sign-in to 3 attempts per 10 seconds, but by default only in production (`NODE_ENV=production`). It keeps the counters in memory, so they reset on restart and aren't shared between server instances. There's no rate limiting in dev or test, which is expected. **For deployment:** run with `NODE_ENV=production`. If more than one server instance runs, set `rateLimit.storage: "database"` in `auth.ts`.

### F6: Users can rename themselves (Info, accepted)

Better Auth's `update-user` lets a signed-in user change their own `name` (and `image`). It can't change `role`, which the tests confirm, or `email`, which is also tested. The name appears in the navbar and in ticket history, where audit events store the user ID and show the user's current name. That's acceptable for internal staff. Admins can see and correct names on the Users page.

### F7: `Secure` cookie only on HTTPS (Info, open)

The session cookie is `HttpOnly` and `SameSite=Lax`, both tested. Better Auth adds `Secure` when `BETTER_AUTH_URL` is HTTPS. **For deployment:** serve over HTTPS with an `https://` `BETTER_AUTH_URL`, or the cookie could be sent over plain HTTP.

### F8: Deleted user's name not kept (Info, known)

Deleting a user keeps their messages and audit events but sets the author and actor to null, shown as "משתמש שנמחק" (deleted user). Who did what is lost by name, but the action itself isn't. This is already listed in the README's known issues. Keeping a name snapshot would need a schema change.

### F9: Email edits and Google linking (Info, accepted)

Google sign-in links automatically to the user with the same verified email (`allowDifferentEmails: false`). An admin who changes a user's email therefore decides which Google account can sign in as that user. Only admins can edit emails, and they're trusted with account management anyway.

## Controls verified as working

All are covered by `server/tests/authz.test.ts`:

- **No session → 401** on `GET /api/me`, `/api/users`, `/api/tickets`, `/api/tickets/stats`, `/api/tickets/:id`, and on every write with a trusted `Origin` (no data changed).
- **Agent → 403** on every `/api/users` route (GET, POST, PATCH, DELETE), with no data changed. Agents can read tickets.
- **Forged role → no effect:**
  - an agent sending `?role=ADMIN`, `X-Role`, `X-User-Role`, `X-Forwarded-User` or a `role` field in the body still gets 403;
  - Better Auth's `update-user` with `role: "ADMIN"` is rejected and the database role stays AGENT;
  - an agent can't change their own email through Better Auth;
  - an admin sending `role` on create or edit gets 400, and a `role` field on a ticket update gets 400.
- **Role is read from the database on every request:** promoting a test user in the database gives them admin access on their next request with the same session, and demoting them removes it.
- **Invalid or revoked session → 401:**
  - a garbage, empty or well-formed but unknown token;
  - a tampered token or signature;
  - a cookie reused after sign-out;
  - a session ended by `revoke-other-sessions` from another device.
- **Foreign or missing `Origin` on writes → 403, no data change,** on `POST/PATCH/DELETE /api/users`, `PATCH /api/tickets/:id` and Better Auth's write routes (F1). GET with a foreign `Origin` stays allowed, and GET routes don't change data.
- **Public sign-up creates no account**, with or without `role: "ADMIN"`: the request is rejected, no user or account row is written, and the email can't sign in.
- **A deleted user's session stops working at once.** Their old cookie gets 401 on `/api/me`, `/api/tickets`, `/api/tickets/stats` and `/api/tickets/:id`. Their sessions and accounts are gone, and they can't sign in again.
- **No user enumeration at sign-in:** an unknown email and a wrong password get the same 401 message.
- **No CORS headers** are sent, so browsers on other origins can't read API responses.

## Test results

| Run | Result |
| --- | --- |
| First run of the new tests, before fixes | 29 passed, 4 failed. The 4 failures are F1–F3, plus one test that failed only because F1 had signed its user out |
| After fixes | 37 of 37 passed (`smoke.test.ts` 3, `authz.test.ts` 34) |
| Stability | 5 full runs in a row: 37/37 each time. Test-database row counts (users, accounts, sessions, tickets and versions, audit events) are the same before and after |
| Two test bugs found and fixed | A test that revoked "other sessions" also ended the shared session; it now uses its own user. A tamper test changed the signature's last base64 character, which can carry unused padding bits and decode to the same signature; it now changes a middle character |
| `npm run db:test` (dev database, rolled back) | PASS |
| `npm run build` | Pass |
| Chrome, dev server | Sign-in and sign-out still work after F1 |
| Dev database | Unchanged |

## Not covered / follow-ups

- **Deployment:** F5 (production mode, shared rate-limit storage) and F7 (HTTPS).
- **Google sign-in** is off in dev and test (no credentials), so the OAuth flow itself wasn't tested.
- **Not built yet:** ticket assignment, replies and the inbound email webhook. Each needs its own authorization tests when added. The webhook will need provider signature checks, not session cookies or `Origin`.
