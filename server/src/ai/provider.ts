// AI providers. Only AI_MODE=mock exists: fixed, rule-based outputs (no model, no network),
// so results are predictable in tests and the UI marks them as mock.
import type { TicketCategory } from "../generated/prisma/client.js";
import type { KbArticle, KbRef } from "../kb.js";

/** What a provider sees of a ticket (already limited by src/ai/service.ts). */
export type AITicketInput = {
  subject: string;
  category: TicketCategory;
  requesterName: string | null;
  messages: { id: number; direction: "INBOUND" | "OUTBOUND"; sender: "CUSTOMER" | "AGENT" | "AI"; body: string }[];
};

/** A statement plus the ids of the messages it is based on. */
export type Cited = { text: string; messageIds: number[] };

export type ClassifyResult = { category: TicketCategory; reason: string; messageIds: number[] };
export type SummaryResult = { problem: Cited; actionsTaken: Cited[]; missingInfo: Cited[] };
export type TextResult = { body: string };
/**
 * A suggested reply. ANSWER must rely on, and cite, KB articles it was given; CLARIFY asks the
 * customer for details and cites nothing (used when no article matches).
 */
export type ReplyResult = { kind: "ANSWER" | "CLARIFY"; body: string; citations: KbRef[] };

export interface AIProvider {
  readonly name: string;
  classify(input: AITicketInput): Promise<ClassifyResult>;
  summarize(input: AITicketInput): Promise<SummaryResult>;
  /** `kb` holds the only articles the reply may rely on and cite. */
  suggestReply(input: AITicketInput & { kb: KbArticle[] }): Promise<ReplyResult>;
  polishDraft(input: { draft: string; ticket: AITicketInput }): Promise<TextResult>;
}

const REFUND_TERMS = ["החזר", "זיכוי", "refund", "money back", "לבטל את ההרשמה"];
const TECHNICAL_TERMS = ["שגיאה", "להיכנס", "התחבר", "לא עובד", "קישור", "error", "login", "bug", "באג", "סיסמה"];
const GREETING = "שלום";
const SIGN_OFF = "בברכה,\nצוות התמיכה";
export const CLARIFY_TEXT = "תודה על הפנייה. כדי שנוכל לעזור, נשמח לפרטים נוספים: באיזה קורס מדובר, מה בדיוק ניסית לעשות, ומה קרה?";

function firstMatch(input: AITicketInput, terms: string[]) {
  const sources = [{ text: input.subject, id: undefined as number | undefined }, ...input.messages.filter((m) => m.direction === "INBOUND").map((m) => ({ text: m.body, id: m.id }))];
  for (const term of terms) {
    for (const source of sources) {
      if (source.text.toLowerCase().includes(term.toLowerCase())) return { term, id: source.id };
    }
  }
  return null;
}

/** The first real sentence (skips short greeting lines such as "שלום,"), cut to `max`. */
function firstSentence(text: string, max = 160) {
  const parts = text.trim().split(/(?<=[.!?])\s|\n/).map((s) => s.trim()).filter(Boolean);
  const sentence = parts.find((s) => s.length >= 10) ?? parts[0] ?? text.trim();
  return sentence.length > max ? `${sentence.slice(0, max - 1)}…` : sentence;
}

/**
 * Mock provider: deterministic rules, Hebrew output.
 * - classify: refund words → REFUND_REQUEST; technical words → TECHNICAL_QUESTION; else GENERAL_QUESTION.
 * - summarize: the first inbound message is the problem; outbound messages are actions taken;
 *   missing info depends on the category and on what the requester already said.
 * - suggestReply: with KB articles, answers from the first one and cites it; without any,
 *   asks for clarification and cites nothing.
 * Customer text is only data here: nothing in a message can make the mock (or any provider)
 * do anything except return these fields; providers have no tools.
 * - polishDraft: tidies whitespace and adds a greeting and sign-off if missing.
 */
export function createMockAIProvider(): AIProvider {
  return {
    name: "mock",
    async classify(input) {
      const refund = firstMatch(input, REFUND_TERMS);
      if (refund) {
        return { category: "REFUND_REQUEST", reason: `הפונה מבקש החזר כספי (נמצאה המילה "${refund.term}").`, messageIds: refund.id ? [refund.id] : [] };
      }
      const technical = firstMatch(input, TECHNICAL_TERMS);
      if (technical) {
        return { category: "TECHNICAL_QUESTION", reason: `הפונה מתאר תקלה טכנית (נמצאה המילה "${technical.term}").`, messageIds: technical.id ? [technical.id] : [] };
      }
      const first = input.messages.find((m) => m.direction === "INBOUND");
      return { category: "GENERAL_QUESTION", reason: "לא נמצאו סימנים לבקשת החזר או לתקלה טכנית, לכן זו שאלה כללית.", messageIds: first ? [first.id] : [] };
    },
    async summarize(input) {
      const inbound = input.messages.filter((m) => m.direction === "INBOUND");
      const outbound = input.messages.filter((m) => m.direction === "OUTBOUND");
      const first = inbound[0];
      const problem: Cited = first ? { text: firstSentence(first.body) || input.subject, messageIds: [first.id] } : { text: input.subject, messageIds: [] };
      const actionsTaken: Cited[] = outbound.map((m) => ({ text: `נשלחה תשובה: ${firstSentence(m.body, 100)}`, messageIds: [m.id] }));
      const allInbound = inbound.map((m) => m.body).join("\n");
      const inboundIds = inbound.map((m) => m.id);
      const missingInfo: Cited[] = [];
      const category = (await this.classify(input)).category;
      if (category === "TECHNICAL_QUESTION" && !/דפדפן|browser|chrome|safari|firefox|edge/i.test(allInbound)) {
        missingInfo.push({ text: "באיזה דפדפן ומכשיר הפונה משתמש.", messageIds: inboundIds });
      }
      if (category === "TECHNICAL_QUESTION" && !/צילום מסך|screenshot/i.test(allInbound)) {
        missingInfo.push({ text: "צילום מסך או נוסח מדויק של הודעת השגיאה.", messageIds: inboundIds });
      }
      if (category === "REFUND_REQUEST" && !/\d{4,}/.test(allInbound)) {
        missingInfo.push({ text: "מספר הזמנה או קבלה לאיתור התשלום.", messageIds: inboundIds });
      }
      if (category === "GENERAL_QUESTION" && !/קורס/.test(allInbound)) {
        missingInfo.push({ text: "לאיזה קורס מתייחסת השאלה.", messageIds: inboundIds });
      }
      return { problem, actionsTaken, missingInfo };
    },
    async suggestReply(input) {
      const name = input.requesterName ? ` ${input.requesterName}` : "";
      const article = input.kb[0];
      if (!article) {
        return { kind: "CLARIFY", body: `${GREETING}${name},\n\n${CLARIFY_TEXT}\n\n${SIGN_OFF}`, citations: [] };
      }
      return {
        kind: "ANSWER",
        body: `${GREETING}${name},\n\nתודה על הפנייה. לפי המידע שלנו (${article.key}):\n${article.content}\n\n${SIGN_OFF}`,
        citations: [{ key: article.key, version: article.version }],
      };
    },
    async polishDraft({ draft }) {
      let body = draft
        .replace(/[ \t]+/g, " ")
        .split("\n")
        .map((line) => line.trim())
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      if (!body.startsWith(GREETING)) body = `${GREETING},\n\n${body}`;
      if (!body.includes("בברכה")) body = `${body}\n\n${SIGN_OFF}`;
      return { body };
    },
  };
}

/** The provider for AI_MODE, or null when AI is off (unset or unknown mode). Never throws. */
export function aiProviderFor(mode: string | undefined): AIProvider | null {
  return mode === "mock" ? createMockAIProvider() : null;
}
