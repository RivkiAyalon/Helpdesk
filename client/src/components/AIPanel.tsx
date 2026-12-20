import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { AIBadge, Citations } from '@/components/AIBits.tsx'
import { aiErrorMessage, type AIClassification, type AISummary } from '@/lib/ai.ts'
import { ApiError, apiGet, apiSend } from '@/lib/api.ts'
import { CATEGORY_LABELS, errorMessage, type TicketDetail } from '@/lib/tickets.ts'

/**
 * AI help on the ticket page: a category suggestion (applied only when the agent approves it)
 * and a summary. AI only suggests; failures show an inline message and nothing else changes.
 */
export default function AIPanel({ ticket, onChange }: { ticket: TicketDetail; onChange: (ticket: TicketDetail) => void }) {
  return (
    <section aria-labelledby="ai-heading" className="mt-8 rounded-lg border border-violet-200 bg-violet-50/30 p-4">
      <h2 id="ai-heading" className="text-lg font-semibold">
        עוזר אוטומטי
      </h2>
      <p className="text-xs text-muted-foreground">ההצעות לא משנות דבר בפנייה עד שתאשרו אותן.</p>
      <ClassifySection ticket={ticket} onChange={onChange} />
      <SummarySection ticketId={ticket.id} />
    </section>
  )
}

function ClassifySection({ ticket, onChange }: { ticket: TicketDetail; onChange: (ticket: TicketDetail) => void }) {
  const [suggestion, setSuggestion] = useState<AIClassification | null>(null)
  const [busy, setBusy] = useState<null | 'ask' | 'apply'>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const closed = ticket.status === 'CLOSED'

  async function ask() {
    setBusy('ask')
    setError(null)
    setNotice(null)
    try {
      setSuggestion(await apiSend<AIClassification>('POST', `/api/tickets/${ticket.id}/ai/classify`, {}))
    } catch (e) {
      setError(aiErrorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  async function apply() {
    if (!suggestion) return
    setBusy('apply')
    setError(null)
    try {
      const { ticket: updated } = await apiSend<{ ticket: TicketDetail }>('PATCH', `/api/tickets/${ticket.id}`, {
        version: ticket.version,
        category: suggestion.category,
        categorySource: 'AI_SUGGESTION',
        aiReason: suggestion.reason,
      })
      onChange(updated)
      setSuggestion(null)
      setNotice(`הקטגוריה שונתה ל"${CATEGORY_LABELS[updated.category]}" ונרשמה בהיסטוריה.`)
    } catch (e) {
      setError(errorMessage(e))
      if (e instanceof ApiError && e.status === 409) {
        const fresh = await apiGet<{ ticket: TicketDetail }>(`/api/tickets/${ticket.id}`).catch(() => null)
        if (fresh) onChange(fresh.ticket)
      }
    } finally {
      setBusy(null)
    }
  }

  const same = suggestion?.category === ticket.category

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">קטגוריה</h3>
        <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={ask}>
          {busy === 'ask' ? 'חושב…' : 'הצעת קטגוריה'}
        </Button>
      </div>
      {suggestion && (
        <div aria-label="הצעת קטגוריה" className="mt-2 rounded-md bg-white p-3 text-sm ring-1 ring-violet-200">
          <p className="flex flex-wrap items-center gap-2">
            <AIBadge mock={suggestion.mock} />
            <span>
              הצעה: <strong>{CATEGORY_LABELS[suggestion.category]}</strong>
            </span>
          </p>
          <p className="mt-1">
            {suggestion.reason}
            <Citations ids={suggestion.messageIds} />
          </p>
          {same ? (
            <p className="mt-2 text-muted-foreground">זו כבר הקטגוריה של הפנייה; אין מה לשנות.</p>
          ) : closed ? (
            <p className="mt-2 text-muted-foreground">הפנייה סגורה, ולכן אי אפשר לשנות את הקטגוריה.</p>
          ) : (
            <div className="mt-2 flex flex-wrap gap-2">
              <Button type="button" size="sm" disabled={busy !== null} onClick={apply}>
                {busy === 'apply' ? 'שומר…' : `אישור: שינוי ל"${CATEGORY_LABELS[suggestion.category]}"`}
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => setSuggestion(null)}>
                דחייה
              </Button>
            </div>
          )}
        </div>
      )}
      {notice && (
        <p role="status" className="mt-2 rounded-md bg-green-50 px-3 py-2 text-sm text-green-800">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

function SummarySection({ ticketId }: { ticketId: number }) {
  const [summary, setSummary] = useState<AISummary | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function summarize() {
    setBusy(true)
    setError(null)
    try {
      setSummary(await apiSend<AISummary>('POST', `/api/tickets/${ticketId}/ai/summarize`, {}))
    } catch (e) {
      setError(aiErrorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">סיכום</h3>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={summarize}>
          {busy ? 'מסכם…' : summary ? 'סיכום מחדש' : 'סיכום הפנייה'}
        </Button>
      </div>
      {summary && (
        <div aria-label="סיכום הפנייה" className="mt-2 space-y-2 rounded-md bg-white p-3 text-sm ring-1 ring-violet-200">
          <AIBadge mock={summary.mock} />
          <div>
            <h4 className="font-medium">הבעיה</h4>
            <p>
              {summary.problem.text}
              <Citations ids={summary.problem.messageIds} />
            </p>
          </div>
          <div>
            <h4 className="font-medium">מה כבר נעשה</h4>
            {summary.actionsTaken.length === 0 ? (
              <p className="text-muted-foreground">עדיין לא נשלחה תשובה.</p>
            ) : (
              <ul className="list-disc ps-5">
                {summary.actionsTaken.map((a, i) => (
                  <li key={i}>
                    {a.text}
                    <Citations ids={a.messageIds} />
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h4 className="font-medium">מידע חסר</h4>
            {summary.missingInfo.length === 0 ? (
              <p className="text-muted-foreground">לא זוהה מידע חסר.</p>
            ) : (
              <ul className="list-disc ps-5">
                {summary.missingInfo.map((m, i) => (
                  <li key={i}>
                    {m.text}
                    <Citations ids={m.messageIds} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
