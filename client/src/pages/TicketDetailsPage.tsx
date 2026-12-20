import { Link, useLocation, useParams } from 'react-router'
import { Button } from '@/components/ui/button'
import { useApi } from '@/lib/api.ts'
import {
  CATEGORY_LABELS,
  SENDER_LABELS,
  actionLabel,
  errorMessage,
  formatDate,
  type TicketDetail,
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
  const { state, reload } = useApi<{ ticket: TicketDetail }>(`/api/tickets/${encodeURIComponent(id ?? '')}`)

  return (
    <main dir="rtl" lang="he" className="px-4 py-10">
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

          {state.kind === 'ready' && <TicketView ticket={state.data.ticket} />}
        </div>
      </div>
    </main>
  )
}

function TicketView({ ticket }: { ticket: TicketDetail }) {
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
        </dl>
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
                className={`rounded-lg border p-4 ${m.direction === 'INBOUND' ? 'bg-white' : 'bg-blue-50/50'}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
                  <span className="font-medium text-foreground">
                    {m.author?.name ?? SENDER_LABELS[m.sender]}
                    <span className="font-normal text-muted-foreground">
                      {' '}
                      · {m.direction === 'INBOUND' ? 'התקבלה' : 'נשלחה'}
                    </span>
                  </span>
                  <time dateTime={m.createdAt}>{formatDate(m.createdAt)}</time>
                </div>
                {/* Plain text only: React escapes it, and pre-wrap keeps the email's line breaks. */}
                <p dir="auto" className="mt-2 text-start break-words whitespace-pre-wrap">
                  {m.body}
                </p>
              </li>
            ))}
          </ol>
        )}
      </section>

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
                <span>{actionLabel(e.action)}</span>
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
