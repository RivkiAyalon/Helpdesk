// Runs AI provider calls safely: limited input, a timeout, validated output, and clear errors.
// AI only suggests. Nothing here writes to the database, so a failure can't block manual work.
import { prisma } from "../db.js";
import { errorFields, log } from "../log.js";
import { findRelevantKb, MAX_KB_ARTICLES } from "../kb.js";
import type { TicketCategory } from "../generated/prisma/client.js";
import { aiProviderFor, type AIProvider, type AITicketInput, type Cited, type ClassifyResult, type SummaryResult, type TextResult } from "./provider.js";

export const AI_LIMITS = {
  /** Most recent messages sent to the provider. */
  maxMessages: 20,
  /** Characters per message body (longer bodies are cut). */
  maxMessageChars: 2_000,
  /** Characters across all bodies; older messages are dropped first. */
  maxTotalChars: 12_000,
  /** A draft to polish may be at most this long (same as a draft). */
  maxDraftChars: 20_000,
  /** Longest accepted output text. */
  maxOutputChars: 20_000,
};

const CATEGORIES: readonly TicketCategory[] = ["GENERAL_QUESTION", "TECHNICAL_QUESTION", "REFUND_REQUEST"];

export type AIErrorCode = "AI_DISABLED" | "AI_TIMEOUT" | "AI_UNAVAILABLE" | "AI_INVALID_OUTPUT" | "AI_MISSING_SOURCE" | "AI_CHANGED_FACTS";
export class AIError extends Error {
  constructor(
    readonly code: AIErrorCode,
    message: string,
  ) {
    super(message);
  }
}

// Test hooks: tests swap in a failing/slow provider or a short timeout. Production uses AI_MODE.
let overrideProvider: AIProvider | null | undefined;
let overrideTimeoutMs: number | undefined;
export function configureAIForTests(options: { provider?: AIProvider | null; timeoutMs?: number } | null) {
  overrideProvider = options ? options.provider : undefined;
  overrideTimeoutMs = options?.timeoutMs;
}

function provider(): AIProvider {
  const p = overrideProvider !== undefined ? overrideProvider : aiProviderFor(process.env.AI_MODE);
  if (!p) throw new AIError("AI_DISABLED", 'AI is off (AI_MODE is not "mock").');
  return p;
}
const timeoutMs = () => overrideTimeoutMs ?? Number(process.env.AI_TIMEOUT_MS ?? 10_000);

/** The ticket as the provider sees it: newest messages first kept, bodies cut, total capped. */
export async function buildAIInput(ticketId: number): Promise<AITicketInput | null> {
  const ticket = await prisma.ticket.findUnique({
    where: { id: ticketId },
    select: {
      subject: true,
      category: true,
      requesterName: true,
      messages: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: AI_LIMITS.maxMessages, select: { id: true, direction: true, sender: true, body: true } },
    },
  });
  if (!ticket) return null;
  const kept: AITicketInput["messages"] = [];
  let total = 0;
  for (const m of ticket.messages) {
    const body = m.body.length > AI_LIMITS.maxMessageChars ? `${m.body.slice(0, AI_LIMITS.maxMessageChars)}…` : m.body;
    if (total + body.length > AI_LIMITS.maxTotalChars && kept.length > 0) break;
    kept.push({ ...m, body });
    total += body.length;
  }
  return { subject: ticket.subject.slice(0, 500), category: ticket.category, requesterName: ticket.requesterName, messages: kept.reverse() };
}

async function call<T>(fn: () => Promise<T>): Promise<T> {
  const ms = timeoutMs();
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new AIError("AI_TIMEOUT", `The AI did not answer within ${ms} ms.`)), ms);
      }),
    ]);
  } catch (error) {
    if (error instanceof AIError) throw error;
    log.warn("ai_provider_error", errorFields(error, { message: false })); // provider errors may echo the prompt
    throw new AIError("AI_UNAVAILABLE", "The AI provider failed.");
  } finally {
    clearTimeout(timer);
  }
}

const invalid = (what: string) => new AIError("AI_INVALID_OUTPUT", `The AI returned an invalid ${what}.`);
const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;

/** Message ids must be a list of ids that exist in the input (no invented citations). */
function checkIds(v: unknown, known: Set<number>, what: string): number[] {
  if (!Array.isArray(v) || v.length > 50 || !v.every((id) => Number.isInteger(id) && known.has(id))) throw invalid(`${what} (unknown or bad message ids)`);
  return [...new Set(v as number[])];
}
function checkCited(v: unknown, known: Set<number>, what: string): Cited {
  const c = v as Cited;
  if (typeof c !== "object" || c === null || !isText(c.text, 1_000)) throw invalid(what);
  return { text: c.text.trim(), messageIds: checkIds(c.messageIds, known, what) };
}

export async function aiClassify(input: AITicketInput): Promise<ClassifyResult & { provider: string }> {
  const p = provider();
  const out = await call(() => p.classify(input));
  const known = new Set(input.messages.map((m) => m.id));
  if (typeof out !== "object" || out === null || !CATEGORIES.includes(out.category) || !isText(out.reason, 500)) throw invalid("classification");
  return { category: out.category, reason: out.reason.trim(), messageIds: checkIds(out.messageIds, known, "classification"), provider: p.name };
}

export async function aiSummarize(input: AITicketInput): Promise<SummaryResult & { provider: string }> {
  const p = provider();
  const out = await call(() => p.summarize(input));
  const known = new Set(input.messages.map((m) => m.id));
  if (typeof out !== "object" || out === null || !Array.isArray(out.actionsTaken) || !Array.isArray(out.missingInfo) || out.actionsTaken.length > 20 || out.missingInfo.length > 20) {
    throw invalid("summary");
  }
  return {
    problem: checkCited(out.problem, known, "summary problem"),
    actionsTaken: out.actionsTaken.map((a) => checkCited(a, known, "summary action")),
    missingInfo: out.missingInfo.map((m) => checkCited(m, known, "summary missing info")),
    provider: p.name,
  };
}

function checkText(out: TextResult, what: string) {
  if (typeof out !== "object" || out === null || !isText(out.body, AI_LIMITS.maxOutputChars)) throw invalid(what);
  return out.body.trim();
}

/**
 * Suggests a reply grounded in the knowledge base. The service picks the relevant KB articles
 * (by keyword, in the subject and customer messages) and hands only those to the provider.
 * Rules checked on the output:
 * - every citation is one of the articles given, with the same version ("missing source" otherwise);
 * - an ANSWER cites at least one article; with no articles, only a CLARIFY with no citations is accepted.
 * Returns the cited articles as `sources` for the UI. Nothing is saved or sent.
 */
export async function aiSuggestReply(input: AITicketInput) {
  const p = provider();
  const kb = await findRelevantKb(prisma, { subject: input.subject, customerTexts: input.messages.filter((m) => m.direction === "INBOUND").map((m) => m.body) });
  const out = await call(() => p.suggestReply({ ...input, kb }));
  const body = checkText(out, "reply suggestion");
  if (out.kind !== "ANSWER" && out.kind !== "CLARIFY") throw invalid("reply suggestion (kind)");
  if (!Array.isArray(out.citations) || out.citations.length > MAX_KB_ARTICLES) throw invalid("reply suggestion (citations)");
  const sources = out.citations.map((c) => {
    const article = kb.find((a) => a.key === c?.key && a.version === c?.version);
    if (!article) throw new AIError("AI_MISSING_SOURCE", "The AI cited a knowledge-base source that wasn't given to it.");
    return { key: article.key, version: article.version, title: article.title, content: article.content };
  });
  if (out.kind === "ANSWER" && sources.length === 0) throw invalid("reply suggestion (an answer must cite the knowledge base)");
  if (kb.length === 0 && out.kind !== "CLARIFY") throw invalid("reply suggestion (no knowledge base matched, so it must ask for clarification)");
  if (out.kind === "CLARIFY" && sources.length > 0) throw invalid("reply suggestion (a clarification cites nothing)");
  return { kind: out.kind, body, sources: dedupe(sources), provider: p.name };
}

const dedupe = <T extends { key: string }>(items: T[]) => items.filter((x, i) => items.findIndex((y) => y.key === x.key) === i);

/** Words that turn a sentence into a promise to the customer (Hebrew and English). */
const COMMITMENT_MARKERS = ["נחזור", "נשלח", "נעדכן", "נבדוק", "נטפל", "נחזיר", "נזכה", "יבוצע", "יועבר", "יוחזר", "מתחייב", "תוך", "עד יום", "we will", "will be", "within"];

/** Facts and commitments in a text: numbers, dates, emails, links, KB keys and promise words. */
export function factsOf(text: string): Set<string> {
  const facts = new Set<string>();
  for (const m of text.matchAll(/https?:\/\/\S+|[\w.+-]+@[\w-]+\.[\w.]+|KB-[A-Z0-9]+-\d{2,}|\d+(?:[.,:/-]\d+)*/g)) facts.add(m[0].replace(/[.,)]+$/, ""));
  const lower = text.toLowerCase();
  for (const marker of COMMITMENT_MARKERS) if (lower.includes(marker)) facts.add(`commitment:${marker}`);
  return facts;
}

/**
 * Polishes the agent's own draft. The result must keep every fact and commitment of the draft
 * (numbers, dates, emails, links, KB keys, promise words such as "תוך" / "נחזור"); otherwise it
 * is rejected as invalid. Nothing is saved: the agent decides whether to use it.
 */
export async function aiPolishDraft(draft: string, input: AITicketInput) {
  const p = provider();
  const body = checkText(await call(() => p.polishDraft({ draft, ticket: input })), "polished draft");
  const kept = factsOf(body);
  const lost = [...factsOf(draft)].filter((f) => !kept.has(f));
  if (lost.length > 0) throw new AIError("AI_CHANGED_FACTS", `The polished text dropped or changed facts or commitments (${lost.slice(0, 5).join(", ")}).`);
  return { body, provider: p.name };
}
