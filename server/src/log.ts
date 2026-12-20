// Technical logs: structured JSON lines for operations (one object per line on stdout).
//
// These are NOT the business audit trail. Business events (who changed what on a ticket) are
// rows in audit_events, kept forever and shown in the ticket history. Logs are for operators:
// request ids, timings, results and errors, and they may be rotated or thrown away.
//
// Never log secrets, cookies, authorization headers or message/draft bodies. The logger enforces
// that: keys that look sensitive are replaced with "[REDACTED]", any configured secret value is
// scrubbed wherever it appears, and long strings are cut.
import "./env.js";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogEntry = { ts: string; level: LogLevel; service: string; event: string } & Record<string, unknown>;
type Sink = (entry: LogEntry) => void;

const LEVELS: Record<LogLevel | "silent", number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
/**
 * Keys whose values are never logged, at any depth: credentials of any kind, and texts written
 * by people (message bodies, drafts). Ids such as draftId or messageId stay visible.
 */
const SENSITIVE_KEY = /pass(word)?|secret|token|cookie|authori[sz]ation|^session$|credential|api[-_]?key|^(body|content|draft|text|html|preview|subject|reason)$/i;

declare global {
  namespace Express {
    interface Request {
      /** Set by the request-log middleware (app.ts); also returned as X-Request-Id. */
      requestId?: string;
    }
  }
}
const MAX_STRING = 300;
const MAX_DEPTH = 4;
const REDACTED = "[REDACTED]";

let service = "server";
/** "server" by default; the worker calls setLogService("worker"). */
export function setLogService(name: string) {
  service = name;
}

/** Secret values from the environment that must never appear in a log line. */
function secretValues(): string[] {
  const values = ["BETTER_AUTH_SECRET", "ADMIN_PASSWORD", "SEED_AGENT_PASSWORD", "GOOGLE_CLIENT_SECRET"].map((k) => process.env[k]);
  const dbUrl = process.env.DATABASE_URL;
  if (dbUrl) {
    try {
      values.push(decodeURIComponent(new URL(dbUrl).password), dbUrl);
    } catch {
      values.push(dbUrl);
    }
  }
  // Longest first, so a whole DATABASE_URL is replaced before its password part breaks the match.
  return values.filter((v): v is string => typeof v === "string" && v.length >= 6).sort((a, b) => b.length - a.length);
}

/** Removes secret values from a string and cuts it to MAX_STRING characters. */
export function scrub(text: string): string {
  let out = text;
  for (const secret of secretValues()) out = out.split(secret).join(REDACTED);
  // Session cookies / bearer tokens that slipped into a message (e.g. an error text).
  out = out.replace(/(session_token=|Bearer\s+)[^\s;,"']+/gi, `$1${REDACTED}`);
  return out.length > MAX_STRING ? `${out.slice(0, MAX_STRING)}…` : out;
}

/** A log-safe copy: sensitive keys redacted, strings scrubbed and cut, depth limited. */
export function sanitize(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return scrub(value);
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return errorFields(value);
  if (depth >= MAX_DEPTH) return "[…]";
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => sanitize(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = SENSITIVE_KEY.test(k) ? REDACTED : sanitize(v, depth + 1);
    return out;
  }
  return String(value);
}

/**
 * Error name, code, and (when safe) a scrubbed message, plus the code locations of the stack.
 * Messages are left out when they may echo data:
 * - Prisma errors (they can include the values of the failed query, e.g. a message body);
 * - errors from code that handles customer text (AI providers, inbound email): pass { message: false }.
 * The stack's first line repeats the message, so only the "at …" frames are kept.
 */
export function errorFields(error: unknown, options: { message?: boolean } = {}) {
  if (!(error instanceof Error)) return { errorName: typeof error, errorMessage: options.message === false ? undefined : scrub(String(error)) };
  const code = (error as { code?: unknown }).code;
  const safeMessage = options.message !== false && !error.name.startsWith("PrismaClient");
  return {
    errorName: error.name,
    errorCode: code !== undefined ? String(code) : undefined,
    errorMessage: safeMessage ? scrub(error.message) : undefined,
    stack: error.stack ? scrub(error.stack.split("\n").filter((l) => l.trim().startsWith("at ")).slice(0, 6).join("\n")) : undefined,
  };
}

const stdoutSink: Sink = (entry) => process.stdout.write(`${JSON.stringify(entry)}\n`);
const sinks = new Set<Sink>([stdoutSink]);
/** Stdout level: LOG_LEVEL, or "silent" under Vitest (tests capture logs instead). */
const stdoutLevel = () => LEVELS[(process.env.LOG_LEVEL as LogLevel | "silent") ?? (process.env.VITEST === "true" ? "silent" : "info")] ?? LEVELS.info;

function write(level: LogLevel, event: string, fields: Record<string, unknown> = {}) {
  const entry = { ts: new Date().toISOString(), level, service, event, ...(sanitize(fields) as Record<string, unknown>) } as LogEntry;
  for (const sink of sinks) {
    if (sink === stdoutSink && LEVELS[level] < stdoutLevel()) continue;
    try {
      sink(entry);
    } catch {
      // A broken sink must never break the request.
    }
  }
}

export const log = {
  debug: (event: string, fields?: Record<string, unknown>) => write("debug", event, fields),
  info: (event: string, fields?: Record<string, unknown>) => write("info", event, fields),
  warn: (event: string, fields?: Record<string, unknown>) => write("warn", event, fields),
  error: (event: string, fields?: Record<string, unknown>) => write("error", event, fields),
};

/** For tests: collects every entry (any level) until stop() is called. */
export function captureLogs() {
  const entries: LogEntry[] = [];
  const sink: Sink = (e) => entries.push(e);
  sinks.add(sink);
  return { entries, text: () => entries.map((e) => JSON.stringify(e)).join("\n"), stop: () => sinks.delete(sink) };
}

/** Milliseconds since `start` (from process.hrtime.bigint()), rounded to 0.1 ms. */
export function msSince(start: bigint) {
  return Math.round(Number(process.hrtime.bigint() - start) / 1e5) / 10;
}

/** "/api/tickets/42/drafts/7?x=1" → "/api/tickets/:id/drafts/:id" (no query, no ids). */
export function routeOf(url: string) {
  return url
    .split("?")[0]
    .split("/")
    .map((seg) => (/^\d+$/.test(seg) || /^[A-Za-z0-9_-]{16,}$/.test(seg) ? ":id" : seg))
    .join("/");
}
