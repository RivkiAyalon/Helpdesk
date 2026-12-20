import { type FormEvent } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useApi } from '@/lib/api.ts'
import {
  CATEGORY_LABELS,
  STATUS_LABELS,
  STATUS_STYLES,
  errorMessage,
  formatDate,
  type TicketCategory,
  type TicketList,
  type TicketStatus,
} from '@/lib/tickets.ts'

const selectClass =
  'h-8 rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50'

/**
 * Tickets list. All filters live in the URL (?status=&category=&q=&page=), so they survive
 * going to a ticket and back, a refresh, or sharing the link.
 */
export default function TicketsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const location = useLocation()
  const status = searchParams.get('status') ?? ''
  const category = searchParams.get('category') ?? ''
  const q = searchParams.get('q') ?? ''
  const page = Number(searchParams.get('page') ?? '1') || 1

  const query = searchParams.toString()
  const { state, reload } = useApi<TicketList>(`/api/tickets${query ? `?${query}` : ''}`)

  /** Changes filters; any change other than the page goes back to page 1. */
  function update(changes: Record<string, string>) {
    const next = new URLSearchParams(searchParams)
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value)
      else next.delete(key)
    }
    if (!('page' in changes)) next.delete('page')
    setSearchParams(next)
  }

  function onSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    update({ q: String(new FormData(event.currentTarget).get('q') ?? '').trim() })
  }

  const hasFilters = Boolean(status || category || q)

  return (
    <main dir="rtl" lang="he" className="px-4 py-10">
      <div className="mx-auto max-w-5xl">
        <h1 className="text-3xl font-bold">פניות</h1>

        <div className="mt-6 flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-sm font-medium">
            סטטוס
            <select className={selectClass} value={status} onChange={(e) => update({ status: e.target.value })}>
              <option value="">הכול</option>
              {(Object.keys(STATUS_LABELS) as TicketStatus[]).map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm font-medium">
            קטגוריה
            <select className={selectClass} value={category} onChange={(e) => update({ category: e.target.value })}>
              <option value="">הכול</option>
              {(Object.keys(CATEGORY_LABELS) as TicketCategory[]).map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABELS[c]}
                </option>
              ))}
            </select>
          </label>
          {/* key={q}: the box resets to the URL's search after Back or "clear filters". */}
          <form key={q} role="search" onSubmit={onSearch} className="flex min-w-0 flex-1 items-end gap-2">
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium">
              חיפוש בנושא או בכתובת המייל
              <Input name="q" type="search" defaultValue={q} maxLength={200} placeholder="לדוגמה: קורס או student@" />
            </label>
            <Button type="submit" variant="outline">
              חיפוש
            </Button>
          </form>
          {hasFilters && (
            <Button type="button" variant="ghost" onClick={() => setSearchParams({})}>
              ניקוי סינון
            </Button>
          )}
        </div>

        <section aria-live="polite" aria-busy={state.kind === 'loading'} className="mt-6">
          {state.kind === 'loading' && <p className="py-12 text-center text-muted-foreground">טוען פניות…</p>}

          {state.kind === 'error' && (
            <div role="alert" className="rounded-lg bg-destructive/10 px-4 py-6 text-center text-destructive">
              <p>{errorMessage(state.error)}</p>
              <Button type="button" variant="outline" className="mt-3" onClick={reload}>
                נסו שוב
              </Button>
            </div>
          )}

          {state.kind === 'ready' && state.data.tickets.length === 0 && (
            <div className="rounded-lg border border-dashed px-4 py-12 text-center text-muted-foreground">
              {hasFilters ? 'לא נמצאו פניות שמתאימות לסינון.' : 'אין עדיין פניות.'}
            </div>
          )}

          {state.kind === 'ready' && state.data.tickets.length > 0 && (
            <>
              <p className="mb-2 text-sm text-muted-foreground">
                {state.data.total} פניות · עמוד {state.data.page} מתוך {state.data.totalPages}
              </p>
              <ul className="divide-y rounded-lg border bg-white">
                {state.data.tickets.map((t) => (
                  <li key={t.id}>
                    <Link
                      to={`/tickets/${t.id}`}
                      state={{ listSearch: location.search }}
                      className="flex flex-col gap-1 px-4 py-3 hover:bg-slate-50 sm:flex-row sm:items-center sm:gap-4"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{t.subject}</span>
                        {/* The block follows the page (right-aligned); only the address reads left to right. */}
                        <span className="block truncate text-sm text-muted-foreground">
                          <span dir="ltr">{t.requesterEmail}</span>
                        </span>
                      </span>
                      <span className="flex shrink-0 flex-wrap items-center gap-2 text-sm">
                        <StatusBadge status={t.status} />
                        <span className="text-muted-foreground">{CATEGORY_LABELS[t.category]}</span>
                        <span className="text-muted-foreground">עודכנה {formatDate(t.updatedAt)}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
              {state.data.totalPages > 1 && (
                <nav aria-label="עמודים" className="mt-4 flex items-center justify-center gap-3">
                  <Button variant="outline" disabled={page <= 1} onClick={() => update({ page: String(page - 1) })}>
                    הקודם
                  </Button>
                  <span className="text-sm">
                    עמוד {state.data.page} מתוך {state.data.totalPages}
                  </span>
                  <Button
                    variant="outline"
                    disabled={page >= state.data.totalPages}
                    onClick={() => update({ page: String(page + 1) })}
                  >
                    הבא
                  </Button>
                </nav>
              )}
            </>
          )}
        </section>
      </div>
    </main>
  )
}

export function StatusBadge({ status }: { status: TicketStatus }) {
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${STATUS_STYLES[status]}`}>
      {STATUS_LABELS[status]}
    </span>
  )
}
