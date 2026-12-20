import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { useApi } from '@/lib/api.ts'
import {
  CATEGORY_LABELS,
  STATUS_LABELS,
  errorMessage,
  formatDate,
  type TicketCategory,
  type TicketStats,
  type TicketStatus,
} from '@/lib/tickets.ts'

/** Dashboard: ticket counts from the database and the most recently updated open tickets. */
export default function HomePage() {
  const { state, reload } = useApi<TicketStats>('/api/tickets/stats')

  return (
    <main className="px-4 py-10">
      <div className="mx-auto max-w-5xl">
        <h1 className="text-3xl font-bold">לוח בקרה</h1>

        <div aria-live="polite" aria-busy={state.kind === 'loading'} className="mt-6">
          {state.kind === 'loading' && <p className="py-12 text-center text-muted-foreground">טוען נתונים…</p>}

          {state.kind === 'error' && (
            <div role="alert" className="rounded-lg bg-destructive/10 px-4 py-6 text-center text-destructive">
              <p>{errorMessage(state.error)}</p>
              <Button type="button" variant="outline" className="mt-3" onClick={reload}>
                נסו שוב
              </Button>
            </div>
          )}

          {state.kind === 'ready' && <Dashboard stats={state.data} />}
        </div>
      </div>
    </main>
  )
}

function Dashboard({ stats }: { stats: TicketStats }) {
  return (
    <>
      <section aria-labelledby="by-status">
        <h2 id="by-status" className="text-lg font-semibold">
          לפי סטטוס
        </h2>
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StatCard to="/tickets" label="כל הפניות" value={stats.total} />
          {(Object.keys(STATUS_LABELS) as TicketStatus[]).map((s) => (
            <StatCard key={s} to={`/tickets?status=${s}`} label={STATUS_LABELS[s]} value={stats.byStatus[s]} />
          ))}
        </div>
      </section>

      <section aria-labelledby="by-category" className="mt-8">
        <h2 id="by-category" className="text-lg font-semibold">
          לפי קטגוריה
        </h2>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {(Object.keys(CATEGORY_LABELS) as TicketCategory[]).map((c) => (
            <StatCard key={c} to={`/tickets?category=${c}`} label={CATEGORY_LABELS[c]} value={stats.byCategory[c]} />
          ))}
        </div>
      </section>

      <section aria-labelledby="recent-open" className="mt-8">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="recent-open" className="text-lg font-semibold">
            פניות פתוחות שעודכנו לאחרונה
          </h2>
          <Link to="/tickets?status=OPEN" className="text-sm font-medium text-blue-700 hover:underline">
            לכל הפניות הפתוחות ←
          </Link>
        </div>
        {stats.recentOpen.length === 0 ? (
          <p className="mt-3 rounded-lg border border-dashed px-4 py-8 text-center text-muted-foreground">
            אין פניות פתוחות.
          </p>
        ) : (
          <ul className="mt-3 divide-y rounded-lg border bg-white">
            {stats.recentOpen.map((t) => (
              <li key={t.id}>
                <Link
                  to={`/tickets/${t.id}`}
                  state={{ listSearch: '?status=OPEN' }}
                  className="flex flex-col gap-1 px-4 py-3 hover:bg-slate-50 sm:flex-row sm:items-center sm:gap-4"
                >
                  <span className="min-w-0 flex-1">
                    <span dir="auto" className="block truncate text-start font-medium">
                      {t.subject}
                    </span>
                    <span className="block truncate text-sm text-muted-foreground">
                      <span dir="ltr">{t.requesterEmail}</span>
                    </span>
                  </span>
                  <span className="shrink-0 text-sm text-muted-foreground">
                    {CATEGORY_LABELS[t.category]} · עודכנה {formatDate(t.updatedAt)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}

/** A count that opens the ticket list with the matching filter. */
function StatCard({ to, label, value }: { to: string; label: string; value: number }) {
  return (
    <Link
      to={to}
      className="block rounded-lg border bg-white p-4 transition-colors hover:border-blue-300 hover:bg-blue-50/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
    >
      <span className="block text-sm text-muted-foreground">{label}</span>
      <span className="mt-1 block text-3xl font-bold tabular-nums">{value}</span>
    </Link>
  )
}
