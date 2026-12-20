import { Router } from "express";
import { prisma } from "../db.js";
import { requireAdmin, requireAuth } from "../middleware/auth.js";
import {
  createUserWithPassword,
  deleteUserChecked,
  normalizeEmail,
  normalizeName,
  UserDeleteBlocked,
  UserExistsError,
  UserInputError,
} from "../users.js";

/** The user shape returned by this API. Never includes password or session data. */
const userSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  createdAt: true,
  _count: { select: { assignedTickets: { where: { status: { not: "CLOSED" } } } } },
} as const;

type UserRow = { _count: { assignedTickets: number } } & Record<string, unknown>;
const toJson = ({ _count, ...user }: UserRow) => ({ ...user, activeAssignedTickets: _count.assignedTickets });

/** Reads a JSON body that may only contain `allowed` keys; returns an error message or the object. */
function readBody(body: unknown, allowed: string[]): Record<string, unknown> | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "Send a JSON object.";
  const extra = Object.keys(body).filter((k) => !allowed.includes(k));
  if (extra.length > 0) return `Unknown field(s): ${extra.join(", ")}.`;
  return body as Record<string, unknown>;
}

export const usersRouter = Router();

// Admins only. requireTrustedOrigin (on /api) also covers POST/PATCH/DELETE here.
usersRouter.use(requireAuth, requireAdmin);

/** GET /api/users: all users, oldest first. */
usersRouter.get("/", async (_req, res) => {
  const users = await prisma.user.findMany({ select: userSelect, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  res.json({ users: users.map(toJson) });
});

/**
 * POST /api/users { name, email, password } creates an AGENT.
 * The role is always set here, never taken from the request.
 */
usersRouter.post("/", async (req, res) => {
  const body = readBody(req.body, ["name", "email", "password"]);
  if (typeof body === "string") {
    res.status(400).json({ error: body });
    return;
  }
  const { name, email, password } = body;
  if (typeof name !== "string" || typeof email !== "string" || typeof password !== "string") {
    res.status(400).json({ error: '"name", "email" and "password" are required strings.' });
    return;
  }
  try {
    const created = await createUserWithPassword({ name, email, password, role: "AGENT" });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: created.id }, select: userSelect });
    res.status(201).json({ user: toJson(user) });
  } catch (error) {
    if (error instanceof UserInputError) {
      res.status(400).json({ error: error.message, code: "INVALID_INPUT" });
      return;
    }
    if (error instanceof UserExistsError) {
      res.status(409).json({ error: error.message, code: "EMAIL_TAKEN" });
      return;
    }
    throw error;
  }
});

/** PATCH /api/users/:id { name?, email? }. Role and password can't be changed here. */
usersRouter.patch("/:id", async (req, res) => {
  const body = readBody(req.body, ["name", "email"]);
  if (typeof body === "string") {
    res.status(400).json({ error: body });
    return;
  }
  const data: { name?: string; email?: string } = {};
  try {
    if (body.name !== undefined) {
      if (typeof body.name !== "string") throw new UserInputError('"name" must be a string.');
      data.name = normalizeName(body.name);
    }
    if (body.email !== undefined) {
      if (typeof body.email !== "string") throw new UserInputError('"email" must be a string.');
      data.email = normalizeEmail(body.email);
    }
    if (data.name === undefined && data.email === undefined) throw new UserInputError('Send "name" and/or "email".');
  } catch (error) {
    if (error instanceof UserInputError) {
      res.status(400).json({ error: error.message, code: "INVALID_INPUT" });
      return;
    }
    throw error;
  }

  try {
    const user = await prisma.user.update({ where: { id: req.params.id }, data, select: userSelect });
    res.json({ user: toJson(user) });
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (code === "P2025") {
      res.status(404).json({ error: "User not found.", code: "NOT_FOUND" });
      return;
    }
    if (code === "P2002") {
      res.status(409).json({ error: `A user with email ${data.email} already exists.`, code: "EMAIL_TAKEN" });
      return;
    }
    throw error;
  }
});

/** DELETE /api/users/:id with the rules in deleteUserChecked (409 with an explanation when blocked). */
usersRouter.delete("/:id", async (req, res) => {
  try {
    const deleted = await prisma.$transaction((tx) => deleteUserChecked(tx, req.user!.id, req.params.id));
    if (!deleted) {
      res.status(404).json({ error: "User not found.", code: "NOT_FOUND" });
      return;
    }
    res.json({ deleted: { id: deleted.id, email: deleted.email }, revokedSessions: deleted.revokedSessions });
  } catch (error) {
    if (error instanceof UserDeleteBlocked) {
      res.status(409).json({ error: error.message, code: error.code, ...error.details });
      return;
    }
    throw error;
  }
});
