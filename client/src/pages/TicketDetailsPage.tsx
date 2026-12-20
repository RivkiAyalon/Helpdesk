import { useEffect, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import AIPanel from '@/components/AIPanel.tsx'
import ReplyComposer from '@/components/ReplyComposer.tsx'
import { Button } from '@/components/ui/button'
import { ApiError, apiGet, apiSend, useApi } from '@/lib/api.ts'
import {
  CATEGORY_LABELS,
  REPLY_STATUS,
  SENDER_LABELS,
  STATUS_ACTIONS,
  actionLabel,
  errorMessage,
  formatDate,
  type TicketCategory,
  type TicketDetail,
  type TicketStatus,
} from '@/lib/tickets.ts'
import { StatusBadge } from './TicketsPage.tsx'

/**
 * One ticket with its messages (oldest first) and audit history.
 * Email bodies are untrusted: they are rendered as React text (escaped), never as HTML.
 */
export default function TicketDetailsPage() {
  const { id } = useParams()
  const location = useLocation()
  // The list passes its query string, so "back" restores the same filters and page.
  const listSearch = (location.state as { listSearch?: string } | null)?.listSearch ?? ''
  const path = `/api/tickets/${encodeURIComponent(id ?? '')}`
  const { state, reload, setData } = useApi<{ ticket: TicketDetail }>(path)

  /** Re-fetch the ticket without showing the loading state (keeps the page and the editor). */
  async function refresh() {
    const fresh = await apiGet<{ ticket: TicketDetail }>(path).catch(() => null)
    if (fresh) setData(fresh)
  }

  // While a reply is queued, check every 4 s so "queued" turns into "sent" (or failed) by itself.
  const queued =
    state.kind === 'ready' && state.data.ticket.messages.some((m) => m.outboxItem?.status === 'PENDING' || m.outboxItem?.status === 'SENDING')
  useEffect(() => {
    if (!queued) return
    const timer = setInterval(() => void refresh(), 4000)
    return () => clearInterval(timer)
    // refresh only depends on the path, which is part of the ticket being shown
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queued, path])

  return (
    <main className="px-4 py-10">
      <div className="mx-auto max-w-3xl">
        <Link to={`/tickets${listSearch}`} className="text-sm font-medium text-blue-700 hover:underline">
          → חזרה לרשימת הפניות
        </Link>

        <div aria-live="polite" aria-busy={state.kind === 'loading'} className="mt-4">
          {state.kind === 'loading' && <p className="py-12 text-center text-muted-foreground">טוען פנייה…</p>}

          {state.kind === 'error' && (
            <div role="alert" className="rounded-lg bg-destructive/10 px-4 py-6 text-center text-destructive">
              <p>{errorMessage(state.error)}</p>
              <Button type="button" variant="outline" className="mt-3" onClick={reload}>
                נסו שוב
              </Button>
            </div>
          )}

          {state.kind === 'ready' && <TicketView ticket={state.data.ticket} onChange={(ticket) => setData({ ticket })} onRefresh={refresh} />}
        </div>
      </div>
    </main>
  )
}

function TicketView({ ticket, onChange, onRefresh }: { ticket: TicketDetail; onChange: (ticket: TicketDetail) => void; onRefresh: () => Promise<void> }) {
  return (
    <article>
      <header>
        <p className="text-sm text-muted-foreground">פנייה #{ticket.id}</p>
        <h1 dir="auto" className="mt-1 text-start text-2xl font-bold break-words">
          {ticket.subject}
        </h1>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <StatusBadge status={ticket.status} />
          <span className="text-muted-foreground">{CATEGORY_LABELS[ticket.category]}</span>
        </div>
        <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">פונה</dt>
          <dd>
            {ticket.requesterName && <span>{ticket.requesterName} </span>}
            <span dir="ltr">&lt;{ticket.requesterEmail}&gt;</span>
          </dd>
          <dt className="text-muted-foreground">משויכת ל</dt>
          <dd>{ticket.assignedTo?.name ?? 'לא משויכת'}</dd>
          <dt className="text-muted-foreground">נפתחה</dt>
          <dd>{formatDate(ticket.createdAt)}</dd>
          <dt className="text-muted-foreground">עודכנה</dt>
          <dd>{formatDate(ticket.updatedAt)}</dd>
          {ticket.parentTicket && (
            <>
              <dt className="text-muted-foreground">המשך של</dt>
              <dd>
                <Link to={`/tickets/${ticket.parentTicket.id}`} className="text-blue-700 hover:underline">
                  #{ticket.parentTicket.id} {ticket.parentTicket.subject}
                </Link>
              </dd>
            </>
          )}
          {ticket.followUps.length > 0 && (
            <>
              <dt className="text-muted-foreground">פניות המשך</dt>
              <dd className="flex flex-col">
                {ticket.followUps.map((f) => (
                  <Link key={f.id} to={`/tickets/${f.id}`} className="text-blue-700 hover:underline">
                    #{f.id} {f.subject}
                  </Link>
                ))}
              </dd>
            </>
          )}
        </dl>
        <TicketControls ticket={ticket} onChange={onChange} />
      </header>

      <section className="mt-8">
        <h2 className="text-lg font-semibold">הודעות ({ticket.messages.length})</h2>
        {ticket.messages.length === 0 ? (
          <p className="mt-2 text-muted-foreground">אין הודעות בפנייה זו.</p>
        ) : (
          <ol className="mt-3 space-y-3">
            {ticket.messages.map((m) => (
              <li
                key={m.id}
                id={`message-${m.id}`}
                className={`rounded-lg border p-4 ${m.direction === 'INBOUND' ? 'bg-white' : 'bg-blue-50/50'}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
                  <span className="font-medium text-foreground">
                    {m.author?.name ?? SENDER_LABELS[m.sender]}
                    <span className="font-normal text-muted-foreground">
                      {' '}
                      · {m.direction === 'INBOUND' ? 'התקבלה' : 'יוצאת'}
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    {m.outboxItem && (
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${REPLY_STATUS[m.outboxItem.status].style}`}
                        data-reply-status={m.outboxItem.status}
                      >
                        {REPLY_STATUS[m.outboxItem.status].label}
                      </span>
                    )}
                    <time dateTime={m.createdAt}>{formatDate(m.createdAt)}</time>
                  </span>
                </div>
                {m.outboxItem && REPLY_STATUS[m.outboxItem.status].help && (
                  <p className="mt-1 text-xs text-muted-foreground">{REPLY_STATUS[m.outboxItem.status].help}</p>
                )}
                {/* Plain text only: React escapes it, and pre-wrap keeps the email's line breaks. */}
                <p dir="auto" className="mt-2 text-start break-words whitespace-pre-wrap">
                  {m.body}
                </p>
              </li>
            ))}
          </ol>
        )}
      </section>

      <AIPanel ticket={ticket} onChange={onChange} />

      <ReplyComposer ticketId={ticket.id} closed={ticket.status === 'CLOSED'} onSent={onRefresh} />

      <section className="mt-8">
        <h2 className="text-lg font-semibold">היסטוריה</h2>
        {ticket.auditEvents.length === 0 ? (
          <p className="mt-2 text-muted-foreground">אין אירועים.</p>
        ) : (
          <ol className="mt-3 space-y-1 text-sm">
            {ticket.auditEvents.map((e) => (
              <li key={e.id} className="flex flex-wrap gap-x-3">
                <time dateTime={e.createdAt} className="text-muted-foreground">
                  {formatDate(e.createdAt)}
                </time>
                <span>{actionLabel(e)}</span>
                <span className="text-muted-foreground">
                  {e.actorType === 'SYSTEM' ? 'מערכת' : (e.actorUser?.name ?? 'משתמש שנמחק')}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </article>
  )
}

const selectClass =
  'h-8 rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50'

/**
 * Status buttons (only the transitions the server allows) and the category picker.
 * Every save sends the version this page shows. If someone else saved first, the server
 * answers 409; we then load the latest ticket and say so, without overwriting anything.
 */
function TicketControls({ ticket, onChange }: { ticket: TicketDetail; onChange: (ticket: TicketDetail) => void }) {
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [confirmingClose, setConfirmingClose] = useState(false)
  const closed = ticket.status === 'CLOSED'

  async function save(change: { status?: TicketStatus; category?: TicketCategory }, okText: string) {
    setBusy(true)
    setNotice(null)
    setConfirmingClose(false)
    try {
      const { ticket: updated } = await apiSend<{ ticket: TicketDetail }>('PATCH', `/api/tickets/${ticket.id}`, {
        version: ticket.version,
        ...change,
      })
      onChange(updated)
      setNotice({ kind: 'ok', text: okText })
    } catch (error) {
      setNotice({ kind: 'error', text: errorMessage(error) })
      if (error instanceof ApiError && error.status === 409) {
        const fresh = await apiGet<{ ticket: TicketDetail }>(`/api/tickets/${ticket.id}`).catch(() => null)
        if (fresh) onChange(fresh.ticket)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-label="עדכון הפנייה" className="mt-5 rounded-lg border bg-white p-4">
      {closed ? (
        <p className="text-sm text-muted-foreground">הפנייה סגורה. לא ניתן לשנות פנייה סגורה.</p>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          {STATUS_ACTIONS[ticket.status].map((action) =>
            action.final ? (
              <Button key={action.to} type="button" variant="outline" disabled={busy} onClick={() => setConfirmingClose(true)}>
                {action.label}
              </Button>
            ) : (
              <Button
                key={action.to}
                type="button"
                disabled={busy}
                onClick={() => save({ status: action.to }, 'הסטטוס עודכן.')}
              >
                {action.label}
              </Button>
            ),
          )}
          <label className="flex flex-col gap-1 text-sm font-medium">
            קטגוריה
            <select
              className={selectClass}
              value={ticket.category}
              disabled={busy}
              onChange={(e) => save({ category: e.target.value as TicketCategory }, 'הקטגוריה עודכנה.')}
            >
              {(Object.keys(CATEGORY_LABELS) as TicketCategory[]).map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABELS[c]}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {confirmingClose && !closed && (
        <div role="alertdialog" aria-label="אישור סגירה" className="mt-3 rounded-md bg-amber-50 p-3 text-sm">
          <p>לסגור את הפנייה? סגירה היא סופית: לא ניתן לפתוח או לשנות פנייה סגורה.</p>
          <div className="mt-2 flex gap-2">
            <Button type="button" variant="destructive" disabled={busy} onClick={() => save({ status: 'CLOSED' }, 'הפנייה נסגרה.')}>
              כן, לסגור
            </Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirmingClose(false)}>
              ביטול
            </Button>
          </div>
        </div>
      )}

      {busy && <p className="mt-3 text-sm text-muted-foreground">שומר…</p>}
      {notice && (
        <p
          role={notice.kind === 'error' ? 'alert' : 'status'}
          className={`mt-3 rounded-md px-3 py-2 text-sm ${notice.kind === 'error' ? 'bg-destructive/10 text-destructive' : 'bg-green-50 text-green-800'}`}
        >
          {notice.text}
        </p>
      )}
    </section>
  )
}
