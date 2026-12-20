import { ApiError } from './api.ts'

// Response shapes of GET /api/tickets and GET /api/tickets/:id (server/src/routes/tickets.ts).

export type TicketStatus = 'OPEN' | 'RESOLVED' | 'CLOSED'
export type TicketCategory = 'GENERAL_QUESTION' | 'TECHNICAL_QUESTION' | 'REFUND_REQUEST'
export type OutboxStatus = 'PENDING' | 'SENDING' | 'SENT' | 'FAILED' | 'UNKNOWN'

/** Reply status as agents see it: PENDING and SENDING are both "queued". */
export const REPLY_STATUS: Record<OutboxStatus, { label: string; style: string; help?: string }> = {
  PENDING: { label: 'בתור לשליחה', style: 'bg-blue-50 text-blue-800 ring-blue-200' },
  SENDING: { label: 'בתור לשליחה', style: 'bg-blue-50 text-blue-800 ring-blue-200' },
  SENT: { label: 'נשלחה', style: 'bg-green-50 text-green-800 ring-green-200' },
  FAILED: { label: 'השליחה נכשלה', style: 'bg-red-50 text-red-800 ring-red-200', help: 'ספק הדואר לא שלח את התשובה. מנהל יכול לטפל בזה בתור השליחה.' },
  UNKNOWN: { label: 'לא ידוע אם נשלחה', style: 'bg-amber-50 text-amber-900 ring-amber-200', help: 'לא ברור אם התשובה הגיעה לנמען. היא לא תישלח שוב אוטומטית; מנהל יבדוק בתור השליחה.' },
}
type UserRef = { id: string; name: string }

export type TicketSummary = {
  id: number
  subject: string
  requesterEmail: string
  requesterName: string | null
  status: TicketStatus
  category: TicketCategory
  createdAt: string
  updatedAt: string
  assignedTo: UserRef | null
}

export type TicketList = {
  tickets: TicketSummary[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

export type TicketDetail = TicketSummary & {
  aiSummary: string | null
  version: number
  parentTicket: { id: number; subject: string } | null
  followUps: { id: number; subject: string }[]
  messages: {
    id: number
    direction: 'INBOUND' | 'OUTBOUND'
    sender: 'CUSTOMER' | 'AGENT' | 'AI'
    body: string
    createdAt: string
    author: UserRef | null
    /** Outbound messages only: where the reply is in the outbox. */
    outboxItem: { status: OutboxStatus; sentAt: string | null; updatedAt: string } | null
  }[]
  auditEvents: {
    id: number
    action: string
    details: { from?: string; to?: string; followUpOf?: number; providerMessageId?: string; error?: string; source?: string } | null
    actorType: 'USER' | 'SYSTEM'
    createdAt: string
    actorUser: UserRef | null
  }[]
}

export type TicketStats = {
  total: number
  byStatus: Record<TicketStatus, number>
  byCategory: Record<TicketCategory, number>
  recentOpen: Pick<TicketSummary, 'id' | 'subject' | 'requesterEmail' | 'category' | 'updatedAt'>[]
}

/**
 * Status changes the server allows (server/src/routes/tickets.ts ALLOWED_TRANSITIONS).
 * The server is the authority; this only decides which buttons to show.
 */
export const STATUS_ACTIONS: Record<TicketStatus, { to: TicketStatus; label: string; final?: boolean }[]> = {
  OPEN: [{ to: 'RESOLVED', label: 'סימון כנפתרה' }],
  RESOLVED: [
    { to: 'OPEN', label: 'פתיחה מחדש' },
    { to: 'CLOSED', label: 'סגירת הפנייה', final: true },
  ],
  CLOSED: [],
}

// ─── Hebrew labels ──────────────────────────────────────────────────────────

export const STATUS_LABELS: Record<TicketStatus, string> = {
  OPEN: 'פתוחה',
  RESOLVED: 'נפתרה',
  CLOSED: 'סגורה',
}

export const CATEGORY_LABELS: Record<TicketCategory, string> = {
  GENERAL_QUESTION: 'שאלה כללית',
  TECHNICAL_QUESTION: 'שאלה טכנית',
  REFUND_REQUEST: 'בקשת החזר',
}

export const SENDER_LABELS: Record<TicketDetail['messages'][number]['sender'], string> = {
  CUSTOMER: 'הפונה',
  AGENT: 'נציג',
  AI: 'מענה אוטומטי',
}

/** A Hebrew line for an audit event. Unknown actions fall back to the raw code, so new ones still show up. */
export function actionLabel(event: Pick<TicketDetail['auditEvents'][number], 'action' | 'details'>) {
  const { from, to } = event.details ?? {}
  switch (event.action) {
    case 'TICKET_CREATED':
      return event.details?.followUpOf ? `הפנייה נוצרה כהמשך לפנייה הסגורה #${event.details.followUpOf}` : 'הפנייה נוצרה'
    case 'REPLY_RECEIVED':
      return 'התקבלה תגובה מהפונה'
    case 'REPLY_APPROVED':
      return 'תשובה אושרה ונכנסה לתור השליחה'
    case 'REPLY_SENT':
      return `התשובה נשלחה (מזהה אצל הספק: ${event.details?.providerMessageId ?? '?'})`
    case 'REPLY_SEND_RETRY':
      return 'השליחה נכשלה זמנית; ניסיון נוסף מתוזמן'
    case 'REPLY_SEND_FAILED':
      return 'שליחת התשובה נכשלה'
    case 'REPLY_SEND_UNKNOWN':
      return 'לא ידוע אם התשובה נשלחה; ממתין לבדיקת מנהל'
    case 'REPLY_RESEND_REQUESTED':
      return 'מנהל ביקש לשלוח את התשובה מחדש'
    case 'REPLY_MARKED_SENT':
      return `מנהל סימן את התשובה כנשלחה (מזהה: ${event.details?.providerMessageId ?? '?'})`
    case 'STATUS_CHANGED':
      return `הסטטוס שונה מ"${label(STATUS_LABELS, from)}" ל"${label(STATUS_LABELS, to)}"`
    case 'CATEGORY_CHANGED':
      return `הקטגוריה שונתה מ"${label(CATEGORY_LABELS, from)}" ל"${label(CATEGORY_LABELS, to)}"${event.details?.source === 'AI_SUGGESTION' ? ' (לפי הצעת העוזר האוטומטי, באישור הנציג)' : ''}`
    default:
      return event.action
  }
}

function label(labels: Record<string, string>, value: string | undefined) {
  return value === undefined ? '?' : (labels[value] ?? value)
}

export const STATUS_STYLES: Record<TicketStatus, string> = {
  OPEN: 'bg-blue-50 text-blue-800 ring-blue-200',
  RESOLVED: 'bg-green-50 text-green-800 ring-green-200',
  CLOSED: 'bg-slate-100 text-slate-700 ring-slate-200',
}

const dateFormat = new Intl.DateTimeFormat('he-IL', { dateStyle: 'short', timeStyle: 'short' })
export function formatDate(iso: string) {
  return dateFormat.format(new Date(iso))
}

/** A Hebrew message for a failed request. */
export function errorMessage(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === 'TICKET_CLOSED') return 'הפנייה סגורה ולא ניתן לשנות אותה.'
    if (error.code === 'INVALID_TRANSITION') return 'אי אפשר לעבור לסטטוס הזה מהסטטוס הנוכחי.'
    if (error.code === 'NO_CHANGE') return 'לא היה מה לשנות: לפנייה כבר יש את הערכים האלה.'
    if (error.status === 401) return 'פג תוקף ההתחברות. יש להתחבר מחדש.'
    if (error.status === 403) return 'אין לכם הרשאה לפעולה הזו.'
    if (error.status === 404) return 'הפנייה לא נמצאה.'
    if (error.status === 409) return 'מישהו אחר עדכן את הפנייה בינתיים. הנתונים רועננו, בדקו ונסו שוב.'
    if (error.status === 400) return 'הבקשה לא תקינה.'
  }
  return 'לא ניתן לטעון את הנתונים. בדקו את החיבור ונסו שוב.'
}
