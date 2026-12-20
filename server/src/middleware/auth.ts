import type { NextFunction, Request, Response } from "express";
import { fromNodeHeaders } from "better-auth/node";
import { auth } from "../auth.js";
import { prisma } from "../db.js";
import type { Role } from "../generated/prisma/client.js";

/** The signed-in user, loaded from the database by requireAuth. */
export type AuthUser = { id: string; name: string; email: string; role: Role };

declare global {
  namespace Express {
    interface Request {
      /** Set by requireAuth. Only trust this, never a role sent by the client. */
      user?: AuthUser;
    }
  }
}

/**
 * 401 unless the request has a valid Better Auth session cookie.
 * The role is read fresh from the database, so a role change applies on the next request
 * and nothing the client sends (body, query, headers) can change it.
 */
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  if (!session) {
    res.status(401).json({ error: "Not signed in." });
    return;
  }
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, name: true, email: true, role: true },
  });
  if (!user) {
    res.status(401).json({ error: "Not signed in." });
    return;
  }
  req.user = user;
  next();
}

/** 403 unless the user is an admin. Use after requireAuth. */
export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    res.status(401).json({ error: "Not signed in." });
    return;
  }
  if (req.user.role !== "ADMIN") {
    res.status(403).json({ error: "Admins only." });
    return;
  }
  next();
}

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * CSRF protection for the whole API, including Better Auth's /api/auth routes: 403 for
 * state-changing requests unless the Origin header equals CLIENT_ORIGIN exactly. A missing
 * Origin is refused too. Fails closed if CLIENT_ORIGIN is not set. Mounted in app.ts on
 * /api before the Better Auth handler.
 */
export function requireTrustedOrigin(req: Request, res: Response, next: NextFunction) {
  if (!UNSAFE_METHODS.has(req.method)) {
    next();
    return;
  }
  const trusted = process.env.CLIENT_ORIGIN;
  if (!trusted || req.get("origin") !== trusted) {
    res.status(403).json({ error: "Untrusted origin." });
    return;
  }
  next();
}
