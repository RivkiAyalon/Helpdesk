import { ApiError } from './api.ts'
import type { TicketCategory } from './tickets.ts'

// Response shapes of /api/tickets/:id/ai/* (server/src/routes/ai.ts).
type Meta = { provider: string; mock: boolean }
export type Cited = { text: string; messageIds: number[] }
export type AIClassification = Meta & { category: TicketCategory; reason: string; messageIds: number[] }
export type AISummary = Meta & { problem: Cited; actionsTaken: Cited[]; missingInfo: Cited[] }
export type AIText = Meta & { body: string }

/** Hebrew text for a failed AI call. AI never blocks manual work, so every message says so. */
export function aiErrorMessage(error: unknown) {
  const tail = ' אפשר להמשיך לעבוד ידנית.'
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'AI_DISABLED':
        return `העוזר האוטומטי כבוי כרגע.${tail}`
      case 'AI_TIMEOUT':
        return `העוזר האוטומטי לא ענה בזמן.${tail}`
      case 'AI_UNAVAILABLE':
        return `העוזר האוטומטי לא זמין כרגע.${tail}`
      case 'AI_INVALID_OUTPUT':
        return `העוזר האוטומטי החזיר תשובה לא תקינה, ולכן היא לא מוצגת.${tail}`
    }
  }
  return `לא ניתן להגיע לעוזר האוטומטי.${tail}`
}
