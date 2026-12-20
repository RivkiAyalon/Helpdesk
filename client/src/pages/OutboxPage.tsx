import { useState } from 'react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError, apiSend, useApi } from '@/lib/api.ts'
import { formatDate } from '@/lib/tickets.ts'

type OutboxItem = {
  id: number
  status: 'FAILED' | 'UNKNOWN'
  toEmail: string
  subject: string
  attempts: number
  lastError: string | null
  updatedAt: string
  ticket: { id: number; subject: string; status: string }
  message: { id: number; body: string; author: { id: string; name: string } | null }
}
type OutboxList = { items: OutboxItem[]; counts: Record<string, number> }

const STATUS_TEXT: Record<OutboxItem['status'], { label: string; help: string; style: string }> = {
  FAILED: {
    label: 'נכשלה',
    help: 'ספק הדואר דחה את ההודעה, או שנגמרו הניסיונות. היא לא נשלחה.',
    style: 'bg-red-50 text-red-800 ring-red-200',
  },
  UNKNOWN: {
    label: 'לא ידוע',
    help: 'לא ברור אם ההודעה נשלחה (שגיאה, תום זמן או קריסה באמצע שליחה). המערכת לא תשלח אותה שוב לבד.',
    style: 'bg-amber-50 text-amber-900 ring-amber-200',
  },
}

function errorText(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === 'STATUS_CHANGED') return 'מצב הפריט השתנה בינתיים. הרשימה רועננה.'
    if (error.code === 'PROVIDER_ID_TAKEN') return 'המזהה הזה כבר שייך להודעה אחרת. בדקו שהעתקתם את המזהה הנכון.'
    if (error.code === 'INVALID_INPUT') return 'יש להזין את המזהה שמופיע אצל ספק הדואר (3–200 תווים).'
    if (error.status === 403) return 'רק מנהלים יכולים לטפל בתור השליחה.'
  }
  return 'הפעולה נכשלה. נסו שוב.'
}

/** Admin view: outgoing replies that failed or whose result is unknown, with recovery actions. */
export default function OutboxPage() {
  const { state, reload } = useApi<OutboxList>('/api/outbox')
  const [notice, setNotice] = useState<string | null>(null)

  return (
    <main className="px-4 py-10">
      <div className="mx-auto max-w-4xl">
        <h1 className="text-3xl font-bold">תור שליחה</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          תשובות יוצאות שדורשות טיפול. פריטים שנשלחו או ממתינים לשליחה לא מופיעים כאן.
        </p>
        {notice && (
          <p role="status" className="mt-4 rounded-md bg-green-50 px-3 py-2 text-sm text-green-800">
            {notice}
          </p>
        )}

        <div aria-live="polite" aria-busy={state.kind === 'loading'} className="mt-6">
          {state.kind === 'loading' && <p className="py-12 text-center text-muted-foreground">טוען…</p>}
          {state.kind === 'error' && (
            <div role="alert" className="rounded-lg bg-destructive/10 px-4 py-6 text-center text-destructive">
              <p>{errorText(state.error)}</p>
              <Button type="button" variant="outline" className="mt-3" onClick={reload}>
                נסו שוב
              </Button>
            </div>
          )}
          {state.kind === 'ready' && (
            <>
              <p className="mb-3 text-sm text-muted-foreground">
                ממתינות {state.data.counts.PENDING ?? 0} · בשליחה {state.data.counts.SENDING ?? 0} · נשלחו {state.data.counts.SENT ?? 0} ·
                נכשלו {state.data.counts.FAILED ?? 0} · לא ידוע {state.data.counts.UNKNOWN ?? 0}
              </p>
              {state.data.items.length === 0 ? (
                <p className="rounded-lg border border-dashed px-4 py-12 text-center text-muted-foreground">
                  אין פריטים שדורשים טיפול.
                </p>
              ) : (
                <ul className="space-y-3">
                  {state.data.items.map((item) => (
                    <OutboxRow
                      key={item.id}
                      item={item}
                      onDone={(text) => {
                        setNotice(text)
                        reload()
                      }}
                    />
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </div>
    </main>
  )
}

function OutboxRow({ item, onDone }: { item: OutboxItem; onDone: (notice: string) => void }) {
  const [mode, setMode] = useState<'view' | 'confirm-retry' | 'mark-sent'>('view')
  const [providerId, setProviderId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const status = STATUS_TEXT[item.status]

  async function act(path: 'retry' | 'mark-sent', body: object, done: string) {
    setBusy(true)
    setError(null)
    try {
      await apiSend('POST', `/api/outbox/${item.id}/${path}`, { expectedStatus: item.status, ...body })
      onDone(done)
    } catch (e) {
      setError(errorText(e))
      if (e instanceof ApiError && e.code === 'STATUS_CHANGED') onDone('מצב הפריט השתנה בינתיים. הרשימה רועננה.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className="rounded-lg border bg-white p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${status.style}`}>{status.label}</span>
        <Link to={`/tickets/${item.ticket.id}`} className="font-medium text-blue-700 hover:underline">
          פנייה #{item.ticket.id}: <span dir="auto">{item.ticket.subject}</span>
        </Link>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">{status.help}</p>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">אל</dt>
        <dd>
          <span dir="ltr">{item.toEmail}</span>
        </dd>
        <dt className="text-muted-foreground">כותב/ת</dt>
        <dd>{item.message.author?.name ?? 'משתמש שנמחק'}</dd>
        <dt className="text-muted-foreground">ניסיונות</dt>
        <dd>{item.attempts}</dd>
        <dt className="text-muted-foreground">עודכן</dt>
        <dd>{formatDate(item.updatedAt)}</dd>
        {item.lastError && (
          <>
            <dt className="text-muted-foreground">שגיאה</dt>
            <dd dir="auto" className="text-start break-words">
              {item.lastError}
            </dd>
          </>
        )}
      </dl>
      <details className="mt-2 text-sm">
        <summary className="cursor-pointer text-muted-foreground">תוכן ההודעה</summary>
        <p dir="auto" className="mt-2 text-start break-words whitespace-pre-wrap">
          {item.message.body}
        </p>
      </details>

      {mode === 'view' && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setMode('confirm-retry')}>
            שליחה מחדש
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setMode('mark-sent')}>
            סימון כנשלח
          </Button>
        </div>
      )}

      {mode === 'confirm-retry' && (
        <div role="alertdialog" aria-label="אישור שליחה מחדש" className="mt-3 rounded-md bg-amber-50 p-3 text-sm">
          {item.status === 'UNKNOWN' ? (
            <p>
              <strong>ייתכן שההודעה כבר הגיעה לנמען.</strong> בדקו קודם אצל ספק הדואר. אם היא שם, השתמשו ב"סימון כנשלח"
              במקום. שליחה מחדש משתמשת באותו מפתח, כך שספק שמכבד מפתחות לא ישלח פעמיים, אבל לא כל ספק מכבד אותם.
            </p>
          ) : (
            <p>ההודעה תחזור לתור והעובד ינסה לשלוח אותה שוב. אם הבעיה לא תוקנה (למשל כתובת שגויה), היא תיכשל שוב.</p>
          )}
          <div className="mt-2 flex gap-2">
            <Button type="button" size="sm" disabled={busy} onClick={() => act('retry', {}, `פנייה #${item.ticket.id}: ההודעה חזרה לתור השליחה.`)}>
              {busy ? 'שומר…' : 'כן, לשלוח מחדש'}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setMode('view')}>
              ביטול
            </Button>
          </div>
        </div>
      )}

      {mode === 'mark-sent' && (
        <form
          className="mt-3 rounded-md bg-slate-50 p-3 text-sm"
          onSubmit={(e) => {
            e.preventDefault()
            act('mark-sent', { providerMessageId: providerId.trim() }, `פנייה #${item.ticket.id}: סומן כנשלח.`)
          }}
        >
          <label htmlFor={`provider-id-${item.id}`} className="block font-medium">
            מזהה ההודעה אצל ספק הדואר
          </label>
          <p className="text-muted-foreground">רק אם וידאתם אצל הספק שההודעה נשלחה. שום דבר לא יישלח.</p>
          <Input id={`provider-id-${item.id}`} dir="ltr" className="mt-2" value={providerId} onChange={(e) => setProviderId(e.target.value)} />
          <div className="mt-2 flex gap-2">
            <Button type="submit" size="sm" disabled={busy || providerId.trim().length < 3}>
              {busy ? 'שומר…' : 'סימון כנשלח'}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setMode('view')}>
              ביטול
            </Button>
          </div>
        </form>
      )}

      {error && (
        <p role="alert" className="mt-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </li>
  )
}
