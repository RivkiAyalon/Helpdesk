// AI suggestions for a ticket, mounted at /api/tickets/:ticketId/ai (requireAuth; POST, so the
// trusted-Origin check applies). Every route only returns a suggestion; none changes data.
// Applying a suggested category goes through PATCH /api/tickets/:id (agent approval + audit).
import { Router, type Request, type Response } from "express";
import { log, msSince } from "../log.js";
import { requireAuth } from "../middleware/auth.js";
import { AI_LIMITS, AIError, aiClassify, aiPolishDraft, aiSuggestReply, aiSummarize, buildAIInput } from "../ai/service.js";

const STATUS_FOR: Record<AIError["code"], number> = { AI_DISABLED: 503, AI_TIMEOUT: 504, AI_UNAVAILABLE: 502, AI_INVALID_OUTPUT: 502, AI_MISSING_SOURCE: 502, AI_CHANGED_FACTS: 502 };

class BadRequest extends Error {
  constructor(
    readonly status: 400 | 404,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Loads the limited ticket input, runs `fn`, and answers with the result or a clear error. */
const handle = (fn: (req: Request, input: NonNullable<Awaited<ReturnType<typeof buildAIInput>>>) => Promise<{ provider: string } & object>) => async (req: Request, res: Response) => {
  const start = process.hrtime.bigint();
  const action = `ai_${req.path.replace(/^\//, "").replace(/-/g, "_")}`;
  const raw = req.params.ticketId;
  // Technical log only: ids, timings and the result code. Never prompts, outputs or reasons.
  const done = (result: string, extra: Record<string, unknown> = {}) =>
    log[result === "ok" ? "info" : "warn"]("ai_action", { requestId: req.requestId, ticketId: Number(raw) || undefined, userId: req.user?.id, action, durationMs: msSince(start), result, ...extra });
  try {
    if (typeof raw !== "string" || !/^\d+$/.test(raw) || Number(raw) > 2147483647) throw new BadRequest(400, "INVALID_INPUT", "Ticket id must be a number.");
    const input = await buildAIInput(Number(raw));
    if (!input) throw new BadRequest(404, "NOT_FOUND", "Ticket not found.");
    const { provider, ...result } = await fn(req, input);
    done("ok", { provider, messagesSent: input.messages.length, sources: (result as { sources?: { key: string; version: number }[] }).sources?.map((s) => `${s.key}@v${s.version}`) });
    res.json({ ...result, provider, mock: provider === "mock" });
  } catch (error) {
    if (error instanceof AIError) {
      done(error.code);
      res.status(STATUS_FOR[error.code]).json({ error: error.message, code: error.code });
      return;
    }
    if (error instanceof BadRequest) {
      done(error.code);
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    throw error;
  }
};

/** Body with exactly these keys (all AI routes take no body except polish). */
function readBody(req: Request, allowed: string[]) {
  const body: unknown = req.body ?? {};
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new BadRequest(400, "INVALID_INPUT", "Send a JSON object.");
  const extra = Object.keys(body).filter((k) => !allowed.includes(k));
  if (extra.length > 0) throw new BadRequest(400, "INVALID_INPUT", `Unknown field(s): ${extra.join(", ")}.`);
  return body as Record<string, unknown>;
}

export const aiRouter = Router({ mergeParams: true });
aiRouter.use(requireAuth);

/** POST .../classify → { category, reason, messageIds }: a suggestion only. */
aiRouter.post("/classify", handle(async (req, input) => (readBody(req, []), aiClassify(input))));

/** POST .../summarize → { problem, actionsTaken[], missingInfo[] }, each { text, messageIds }. */
aiRouter.post("/summarize", handle(async (req, input) => (readBody(req, []), aiSummarize(input))));

/** POST .../suggest-reply → { body }: text the agent may copy into the editor. */
aiRouter.post("/suggest-reply", handle(async (req, input) => (readBody(req, []), aiSuggestReply(input))));

/** POST .../polish { draft } → { body }: a tidied version of the agent's own text. */
aiRouter.post(
  "/polish",
  handle(async (req, input) => {
    const { draft } = readBody(req, ["draft"]);
    if (typeof draft !== "string" || !draft.trim()) throw new BadRequest(400, "INVALID_INPUT", '"draft" must be non-empty text.');
    if (draft.length > AI_LIMITS.maxDraftChars) throw new BadRequest(400, "INVALID_INPUT", `"draft" must be at most ${AI_LIMITS.maxDraftChars} characters.`);
    return aiPolishDraft(draft, input);
  }),
);
