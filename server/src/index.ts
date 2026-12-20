import "dotenv/config";
import express from "express";
import { toNodeHandler } from "better-auth/node";
import { auth } from "./auth.js";
import { prisma } from "./db.js";
import { requireAuth, requireTrustedOrigin } from "./middleware/auth.js";
import { ticketsRouter } from "./routes/tickets.js";
import { usersRouter } from "./routes/users.js";

const app = express();
const port = Number(process.env.PORT ?? 3000);

// Better Auth must be mounted before express.json(), which would consume the body.
app.all("/api/auth/*splat", toNodeHandler(auth));

app.use(express.json());
// Every state-changing /api request must come from the client's origin.
app.use("/api", requireTrustedOrigin);

app.get("/api/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});

app.use("/api/users", usersRouter); // admins only
app.use("/api/tickets", ticketsRouter);

app.get("/api/health", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ok", database: "connected" });
  } catch (error) {
    console.error("Database health check failed:", error);
    res.status(503).json({ status: "error", database: "unreachable" });
  }
});

app.listen(port, () => {
  console.log(`Server listening on http://localhost:${port}`);
});
