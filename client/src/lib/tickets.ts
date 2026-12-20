import { ApiError } from './api.ts'

// Response shapes of GET /api/tickets and GET /api/tickets/:id (server/src/routes/tickets.ts).

export type TicketStatus = 'OPEN' | 'RESOLVED' | 'CLOSED'
export type TicketCategory = 'GENERAL_QUESTION' | 'TECHNICAL_QUESTION' | 'REFUND_REQUEST'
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
  }[]
  auditEvents: {
    id: number
    action: string
    actorType: 'USER' | 'SYSTEM'
    createdAt: string
    actorUser: UserRef | null
  }[]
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

const ACTION_LABELS: Record<string, string> = {
  TICKET_CREATED: 'הפנייה נוצרה',
}

/** Unknown actions fall back to the raw code, so new audit actions still show up. */
export function actionLabel(action: string) {
  return ACTION_LABELS[action] ?? action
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
    if (error.status === 401) return 'פג תוקף ההתחברות. יש להתחבר מחדש.'
    if (error.status === 404) return 'הפנייה לא נמצאה.'
    if (error.status === 400) return 'הבקשה לא תקינה.'
  }
  return 'לא ניתן לטעון את הנתונים. בדקו את החיבור ונסו שוב.'
}
