// Knowledge base: articles with stable keys (KB-LOGIN-01) and versions. Suggested replies may
// cite only the articles the service retrieved for that ticket (see src/ai/service.ts).
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { PrismaClient, TicketCategory } from "./generated/prisma/client.js";

export type KbArticle = { key: string; version: number; title: string; content: string; category: TicketCategory | null; keywords: string[] };
/** What a citation names: an exact article version. */
export type KbRef = { key: string; version: number };

export const KB_FIXTURES_DIR = path.resolve(import.meta.dirname, "../fixtures/kb");
const KEY_PATTERN = /^KB-[A-Z0-9]+-\d{2,}$/;
const CATEGORIES: readonly TicketCategory[] = ["GENERAL_QUESTION", "TECHNICAL_QUESTION", "REFUND_REQUEST"];
/** Most articles handed to the AI for one ticket. */
export const MAX_KB_ARTICLES = 3;

function parseArticle(raw: unknown, file: string): KbArticle {
  const o = raw as Record<string, unknown>;
  const fail = (why: string) => new Error(`KB fixture ${file}: ${why}`);
  if (typeof o !== "object" || o === null) throw fail("not an object");
  if (typeof o.key !== "string" || !KEY_PATTERN.test(o.key)) throw fail("key must look like KB-LOGIN-01");
  if (!Number.isInteger(o.version) || (o.version as number) < 1) throw fail("version must be a whole number ≥ 1");
  if (typeof o.title !== "string" || !o.title.trim() || typeof o.content !== "string" || !o.content.trim()) throw fail("title and content are required");
  if (o.category !== undefined && o.category !== null && !CATEGORIES.includes(o.category as TicketCategory)) throw fail("unknown category");
  if (!Array.isArray(o.keywords) || !o.keywords.every((k) => typeof k === "string" && k.trim())) throw fail("keywords must be a list of words");
  return { key: o.key, version: o.version as number, title: o.title, content: o.content, category: (o.category as TicketCategory) ?? null, keywords: o.keywords as string[] };
}

export async function loadKbFixtures(): Promise<KbArticle[]> {
  const files = (await readdir(KB_FIXTURES_DIR)).filter((f) => f.endsWith(".json")).sort();
  return Promise.all(files.map(async (f) => parseArticle(JSON.parse(await readFile(path.join(KB_FIXTURES_DIR, f), "utf8")), f)));
}

/** Inserts KB articles whose key is missing. Existing articles are never changed (like the demo seed). */
export async function seedKnowledgeBase(prisma: PrismaClient) {
  const results: { key: string; version: number; created: boolean }[] = [];
  for (const a of await loadKbFixtures()) {
    const existing = await prisma.knowledgeBaseArticle.findUnique({ where: { key: a.key }, select: { version: true } });
    if (!existing) await prisma.knowledgeBaseArticle.create({ data: a });
    results.push({ key: a.key, version: existing?.version ?? a.version, created: !existing });
  }
  return results;
}

/**
 * Articles relevant to a ticket: any keyword found (case-insensitive) in the subject or in a
 * customer message. Most matches first, then key order; at most MAX_KB_ARTICLES.
 */
export async function findRelevantKb(prisma: PrismaClient, text: { subject: string; customerTexts: string[] }): Promise<KbArticle[]> {
  const haystack = [text.subject, ...text.customerTexts].join("\n").toLowerCase();
  const all = await prisma.knowledgeBaseArticle.findMany({
    select: { key: true, version: true, title: true, content: true, category: true, keywords: true },
    orderBy: { key: "asc" },
  });
  return all
    .map((a) => ({ a, hits: a.keywords.filter((k) => haystack.includes(k.toLowerCase())).length }))
    .filter((x) => x.hits > 0)
    .sort((x, y) => y.hits - x.hits || x.a.key.localeCompare(y.a.key))
    .slice(0, MAX_KB_ARTICLES)
    .map((x) => x.a);
}
